/**
 * 智能筛选的共享选项定义。每个频道有自己的维度组合（动态调整）：
 * 类型集、地区集、时间集、评分集都按频道定制，不再七个频道同一套。
 * 数据底座为资源站真实片库，服务端还会回传各选项的实际数量（facets）。
 */

export interface FilterChannel {
  value: string;
  label: string;
  /** 豆瓣探索接口的基础标签（类型=全部时使用） */
  baseTags: string[];
  /** 类型过滤：movie / tv / any */
  typeFilter: 'movie' | 'tv' | 'any';
  /** 类型是否直接作为探索标签拉取（false 时按解析出的类型字段过滤） */
  genreAsTag: boolean;
  /** 类型行的名称（类型/题材/风格） */
  genreLabel: string;
  genres: string[];
  /** 本频道展示的地区选项（FILTER_AREAS 的 value 子集） */
  areas: string[];
  /** 本频道展示的时间选项（FILTER_YEARS 的 value 子集） */
  years: string[];
  /** 本频道展示的评分选项（FILTER_RATINGS 的 value 子集；空数组=不显示评分行） */
  ratings: string[];
}

const ALL_AREAS = ['all', 'cn', 'hk', 'tw', 'us', 'kr', 'jp', 'th', 'uk', 'other'];
const ALL_YEARS = [
  'all', '2026', '2025', '2024', '2023', '2022', '2021', '2020',
  '2010s', '2000s', '1990s', '1980s',
];
const RECENT_YEARS = [
  'all', '2026', '2025', '2024', '2023', '2022', '2021', '2020', '2010s',
];
const ALL_RATINGS = ['all', '9', '8', '7', '6'];

export const FILTER_CHANNELS: FilterChannel[] = [
  {
    value: 'all',
    label: '全部',
    baseTags: ['电影', '电视剧'],
    typeFilter: 'any',
    genreAsTag: true,
    genreLabel: '类型',
    genres: [
      '全部', '动作', '喜剧', '爱情', '科幻', '悬疑', '犯罪', '古装',
      '都市', '家庭', '奇幻', '战争', '武侠', '恐怖', '冒险', '历史',
    ],
    areas: ALL_AREAS,
    years: ALL_YEARS,
    ratings: ALL_RATINGS,
  },
  {
    value: 'tv',
    label: '电视剧',
    baseTags: ['电视剧'],
    typeFilter: 'tv',
    genreAsTag: true,
    genreLabel: '类型',
    genres: [
      '全部', '古装', '悬疑', '爱情', '犯罪', '都市', '家庭', '谍战',
      '军旅', '武侠', '科幻', '奇幻', '偶像', '年代', '战争', '穿越',
      '仙侠', '宫廷', '商战', '警匪', '农村', '励志', '惊悚', '推理',
    ],
    areas: ALL_AREAS,
    years: ALL_YEARS,
    ratings: ALL_RATINGS,
  },
  {
    value: 'movie',
    label: '电影',
    baseTags: ['电影'],
    typeFilter: 'movie',
    genreAsTag: true,
    genreLabel: '类型',
    genres: [
      '全部', '动作', '喜剧', '爱情', '科幻', '悬疑', '犯罪', '恐怖',
      '奇幻', '冒险', '战争', '武侠', '历史', '传记', '歌舞', '家庭',
      '灾难', '动画', '纪录片', '惊悚', '推理',
    ],
    areas: ALL_AREAS,
    years: ALL_YEARS,
    ratings: ALL_RATINGS,
  },
  {
    value: 'show',
    label: '综艺',
    baseTags: ['综艺'],
    typeFilter: 'tv',
    genreAsTag: true,
    genreLabel: '题材',
    genres: [
      '全部', '真人秀', '脱口秀', '选秀', '访谈', '旅行', '美食',
      '音乐', '情感', '亲子', '文化', '游戏', '搞笑', '晚会',
    ],
    // 综艺主要看内地/韩国/欧美，泰国英国基本没量
    areas: ['all', 'cn', 'kr', 'us', 'jp', 'hk', 'tw', 'other'],
    years: RECENT_YEARS,
    // 综艺评分普遍不高，去掉 9 分档
    ratings: ['all', '8', '7', '6'],
  },
  {
    value: 'anime',
    label: '动漫',
    baseTags: ['动画', '日本动画'],
    typeFilter: 'any',
    genreAsTag: false,
    genreLabel: '风格',
    genres: [
      '全部', '动作', '冒险', '喜剧', '爱情', '科幻', '悬疑', '奇幻',
      '战争', '历史', '家庭', '运动', '音乐', '搞笑', '治愈',
    ],
    // 动漫就是日/中/美/韩四家
    areas: ['all', 'jp', 'cn', 'us', 'kr', 'other'],
    years: [...RECENT_YEARS, '2000s', '1990s'],
    ratings: ['all', '9', '8', '7'],
  },
  {
    value: 'doc',
    label: '纪录片',
    baseTags: ['纪录片'],
    typeFilter: 'any',
    genreAsTag: false,
    genreLabel: '题材',
    genres: [
      '全部', '自然', '历史', '人文', '美食', '旅行', '科技',
      '传记', '战争', '体育', '文化', '家庭',
    ],
    areas: ['all', 'cn', 'us', 'uk', 'jp', 'other'],
    years: [...RECENT_YEARS, '2000s'],
    ratings: ['all', '9', '8', '7'],
  },
  {
    value: 'short',
    label: '短剧',
    baseTags: ['短剧'],
    typeFilter: 'tv',
    genreAsTag: false,
    genreLabel: '题材',
    genres: [
      '全部', '爱情', '悬疑', '古装', '都市', '家庭', '喜剧',
      '穿越', '逆袭', '重生', '豪门', '甜宠',
    ],
    // 短剧基本是内地出品，港台少量
    areas: ['all', 'cn', 'hk', 'tw', 'other'],
    // 短剧是近几年的东西
    years: ['all', '2026', '2025', '2024', '2023', '2022'],
    // 短剧评分普遍缺失，不显示评分行
    ratings: [],
  },
];

export const FILTER_AREAS: { value: string; label: string; match: string[] }[] = [
  { value: 'all', label: '全部', match: [] },
  { value: 'cn', label: '内地', match: ['中国大陆'] },
  { value: 'hk', label: '中国香港', match: ['中国香港'] },
  { value: 'tw', label: '中国台湾', match: ['中国台湾'] },
  { value: 'us', label: '美国', match: ['美国'] },
  { value: 'kr', label: '韩国', match: ['韩国'] },
  { value: 'jp', label: '日本', match: ['日本'] },
  { value: 'th', label: '泰国', match: ['泰国'] },
  { value: 'uk', label: '英国', match: ['英国'] },
  { value: 'other', label: '其他', match: [] },
];

export const FILTER_YEARS: { value: string; label: string; min: number; max: number }[] = [
  { value: 'all', label: '全部', min: 0, max: 9999 },
  { value: '2026', label: '2026', min: 2026, max: 2026 },
  { value: '2025', label: '2025', min: 2025, max: 2025 },
  { value: '2024', label: '2024', min: 2024, max: 2024 },
  { value: '2023', label: '2023', min: 2023, max: 2023 },
  { value: '2022', label: '2022', min: 2022, max: 2022 },
  { value: '2021', label: '2021', min: 2021, max: 2021 },
  { value: '2020', label: '2020', min: 2020, max: 2020 },
  { value: '2010s', label: '10年代', min: 2010, max: 2019 },
  { value: '2000s', label: '00年代', min: 2000, max: 2009 },
  { value: '1990s', label: '90年代', min: 1990, max: 1999 },
  { value: '1980s', label: '80年代及以前', min: 0, max: 1989 },
];

export const FILTER_RATINGS: { value: string; label: string; min: number }[] = [
  { value: 'all', label: '全部', min: 0 },
  { value: '9', label: '9分以上', min: 9 },
  { value: '8', label: '8分以上', min: 8 },
  { value: '7', label: '7分以上', min: 7 },
  { value: '6', label: '6分以上', min: 6 },
];

export const FILTER_SORTS: { value: string; label: string }[] = [
  { value: 'hot', label: '最热' },
  { value: 'latest', label: '最新' },
  { value: 'rating', label: '高分' },
];
