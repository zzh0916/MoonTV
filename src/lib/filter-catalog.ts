import {
fetchWithTimeout,
getSourceTypes,
matchTypeIds,
} from '@/lib/category';
import { CANONICAL_CATEGORIES} from '@/lib/category-shared';
import { ApiSite} from '@/lib/config';
import { mapSearchItem} from '@/lib/downstream';
import {
FILTER_AREAS,
FILTER_CHANNELS,
FILTER_RATINGS,
FILTER_YEARS,
} from '@/lib/filter-shared';
import { SearchResult} from '@/lib/types';

/**
* 筛选页主查询：按条件查资源站真实片库（ac=videolist），
* 用 vod_area / vod_year / vod_score / vod_class 做精确过滤，
* 逐页深挖直到凑够当前页。数据量远大于豆瓣推荐池，且结果可直接播放。
*/

export interface CatalogGroup {
title: string;
year: string;
poster: string;
rate: string;
sourceCount: number;
latestTime: string;
items: SearchResult[];
}

export interface CatalogResult {
groups: CatalogGroup[];
hasMore: boolean;
totalApprox: number;
}

const PAGE_SIZE = 30;
// 单次请求子请求预算（类型表 + 片库查询），Cloudflare 免费版约 50 次/请求
const SUBREQUEST_BUDGET = 44;

const CHANNEL_CATEGORIES: Record<string, string[]> = {
movie: CANONICAL_CATEGORIES.filter((c) => c.group === '电影').map((c) => c.name),
tv: CANONICAL_CATEGORIES.filter((c) => c.group === '电视剧').map((c) => c.name),
show: ['综艺'],
anime: CANONICAL_CATEGORIES.filter((c) => c.group === '动漫').map((c) => c.name),
doc: ['纪录片'],
short: ['短剧'],
};
CHANNEL_CATEGORIES.all = [
...CHANNEL_CATEGORIES.movie,
...CHANNEL_CATEGORIES.tv,
...CHANNEL_CATEGORIES.show,
...CHANNEL_CATEGORIES.anime,
...CHANNEL_CATEGORIES.doc,
...CHANNEL_CATEGORIES.short,
];

// vod_area 的地区写法（各站不统一，全部收录）
const AREA_VOD_VALUES: Record<string, string[]> = {
cn: ['中国大陆', '大陆', '内地', '中国'],
hk: ['中国香港', '香港'],
tw: ['中国台湾', '台湾'],
us: ['美国'],
kr: ['韩国'],
jp: ['日本'],
th: ['泰国'],
uk: ['英国'],
};
const KNOWN_AREAS = Object.values(AREA_VOD_VALUES).flat();

interface RawItem {
vod_id?: string | number;
vod_name?: string;
vod_year?: string;
vod_area?: string;
vod_class?: string;
vod_score?: string;
vod_time?: string;
vod_pic?: string;
[key: string]: unknown;
}

function normalizeTitle(title: string): string {
  return title
    .replace(
      /[\s\u3000\u00b7\u30fb\-\u2014_\uff1a:,\u3002\uff0e.!\uff01?\uff1f\uff08\uff09()\u3010\u3011[\]]/g,
      ''
    )
    .toLowerCase();
}

export async function queryCatalog(
channelValue: string,
genre: string,
areaValue: string,
yearValue: string,
ratingValue: string,
sort: string,
page: number,
apiSites: ApiSite[]
): Promise<CatalogResult> {
const channel =
FILTER_CHANNELS.find((c) => c.value === channelValue) || FILTER_CHANNELS[0];
const area = FILTER_AREAS.find((a) => a.value === areaValue) || FILTER_AREAS[0];
const yearOpt = FILTER_YEARS.find((y) => y.value === yearValue) || FILTER_YEARS[0];
const ratingOpt =
FILTER_RATINGS.find((r) => r.value === ratingValue) || FILTER_RATINGS[0];

// 频道+类型 -> 要查的统一分类；电影类型有对应分类时直接查该分类，
// 其余情况用 vod_class 关键词过滤
let categoryNames = CHANNEL_CATEGORIES[channel.value] || CHANNEL_CATEGORIES.all;
let genreKeyword = '';
if (genre!== '全部') {
if (channel.value === 'movie' && categoryNames.includes(`${genre}片`)) {
categoryNames = [`${genre}片`];
} else {
genreKeyword = genre;
}
}
const categories = CANONICAL_CATEGORIES.filter((c) =>
categoryNames.includes(c.name)
);

let budget = SUBREQUEST_BUDGET;

// 阶段一：类型表（缓存优先）
const typeResults: { site: ApiSite; types: { typeId: string; typeName: string}[]}[] = [];
const uncached: ApiSite[] = [];
for (const site of apiSites) {
// getSourceTypes 内部有缓存，这里无法预知是否命中；先全部走它，预算按实际拉取扣减
uncached.push(site);
}
const typeBatch = uncached.slice(0, Math.max(0, budget - 16));
const fetchedTypes = await Promise.all(
typeBatch.map(async (site) => ({ site,...(await getSourceTypes(site))}))
);
budget -= fetchedTypes.filter((r) => r.fetched).length;
fetchedTypes.forEach(({ site, types}) => typeResults.push({ site, types}));

// 阶段二：组装查询目标（源 × 类型），逐页深挖
interface Target {
site: ApiSite;
typeId: string;
nextPage: number;
exhausted: boolean;
total: number;
}
const targets: Target[] = [];
for (const { site, types} of typeResults) {
const typeIdSet = new Set<string>();
for (const category of categories) {
matchTypeIds(types, category).forEach((id) => typeIdSet.add(id));
}
typeIdSet.forEach((typeId) =>
targets.push({ site, typeId, nextPage: 1, exhausted: false, total: 0})
);
}
if (targets.length === 0) return { groups: [], hasMore: false, totalApprox: 0};

const need = page * PAGE_SIZE + 1;
const groupsMap = new Map<string, CatalogGroup>();
const seenSourceItem = new Set<string>();

const passes = (item: RawItem): boolean => {
const vodArea = (item.vod_area || '').trim();
if (area.value!== 'all') {
if (area.value === 'other') {
if (!vodArea || KNOWN_AREAS.includes(vodArea)) return false;
} else if (!AREA_VOD_VALUES[area.value]?.includes(vodArea)) {
return false;
}
}
const yearNum = parseInt(item.vod_year || '') || 0;
if (yearOpt.value!== 'all' && (yearNum < yearOpt.min || yearNum > yearOpt.max)) {
return false;
}
if (ratingOpt.min > 0) {
const score = parseFloat(item.vod_score || '') || 0;
if (score < ratingOpt.min) return false;
}
if (genreKeyword) {
const cls = item.vod_class || '';
if (!cls.includes(genreKeyword)) return false;
}
return true;
};

const addItems = (list: RawItem[], site: ApiSite) => {
for (const item of list) {
const title = (item.vod_name || '').trim();
if (!title) continue;
const sourceItemKey = `${site.key}:${item.vod_id}`;
if (seenSourceItem.has(sourceItemKey)) continue;
seenSourceItem.add(sourceItemKey);
if (!passes(item)) continue;
const year = (item.vod_year || '').trim();
const key = `${normalizeTitle(title)}|${year}`;
const score = parseFloat(item.vod_score || '') || 0;
const existing = groupsMap.get(key);
const mapped = mapSearchItem(item as never, site);
if (existing) {
existing.items.push(mapped);
existing.sourceCount = existing.items.length;
if (score > 0 && score > (parseFloat(existing.rate) || 0)) {
existing.rate = score.toFixed(1);
}
if ((item.vod_time || '') > existing.latestTime) {
existing.latestTime = item.vod_time || '';
}
} else {
groupsMap.set(key, {
title,
year,
poster: item.vod_pic || mapped.poster || '',
rate: score > 0? score.toFixed(1): '',
sourceCount: 1,
latestTime: item.vod_time || '',
items: [mapped],
});
}
}
};

let totalApprox = 0;
// 轮询目标逐页拉取：先把每个目标的第 1 页拉完（拿到 total），再按需深挖
while (budget > 0 && groupsMap.size < need) {
const active = targets.filter((t) =>!t.exhausted);
if (active.length === 0) break;
const batch = active.slice(0, Math.max(1, Math.min(active.length, budget)));
const results = await Promise.all(
batch.map(async (target) => {
const url = `${target.site.api}?ac=videolist&t=${encodeURIComponent(
target.typeId
)}&pg=${target.nextPage}`;
const resp = await fetchWithTimeout(url);
if (!resp ||!resp.ok) {
target.exhausted = true;
return;
}
try {
const data = await resp.json();
if (!data ||!Array.isArray(data.list)) {
target.exhausted = true;
return;
}
if (target.nextPage === 1) target.total = data.total || 0;
addItems(data.list as RawItem[], target.site);
if ((data.pagecount || 1) <= target.nextPage || data.list.length === 0) {
target.exhausted = true;
} else {
target.nextPage++;
}
} catch {
target.exhausted = true;
}
})
);
void results;
budget -= batch.length;
}
totalApprox = targets.reduce((sum, t) => sum + t.total, 0);

const groups = Array.from(groupsMap.values());
if (sort === 'latest') {
groups.sort(
(a, b) =>
b.latestTime.localeCompare(a.latestTime) || b.sourceCount - a.sourceCount
);
} else if (sort === 'rating') {
groups.sort(
(a, b) =>
(parseFloat(b.rate) || 0) - (parseFloat(a.rate) || 0) ||
b.sourceCount - a.sourceCount
);
} else {
groups.sort(
(a, b) =>
b.sourceCount - a.sourceCount ||
b.latestTime.localeCompare(a.latestTime)
);
}

return {
groups: groups.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
hasMore: groups.length > page * PAGE_SIZE || targets.some((t) =>!t.exhausted),
totalApprox,
};
}
