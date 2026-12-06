/** 分类浏览的统一分类定义（前后端共享，无服务端依赖） */

export interface CanonicalCategory {
  name: string;
  group: string;
  /** 匹配资源站 type_name 的关键词（按长度降序匹配，越具体越优先） */
  keywords: string[];
}

export const CANONICAL_CATEGORIES: CanonicalCategory[] = [
  // 电影
  { name: '动作片', group: '电影', keywords: ['动作片', '动作'] },
  { name: '喜剧片', group: '电影', keywords: ['喜剧片', '喜剧'] },
  { name: '爱情片', group: '电影', keywords: ['爱情片', '爱情'] },
  { name: '科幻片', group: '电影', keywords: ['科幻片', '科幻'] },
  { name: '恐怖片', group: '电影', keywords: ['恐怖片', '恐怖'] },
  { name: '剧情片', group: '电影', keywords: ['剧情片', '剧情'] },
  { name: '战争片', group: '电影', keywords: ['战争片', '战争'] },
  { name: '犯罪片', group: '电影', keywords: ['犯罪片', '犯罪'] },
  { name: '悬疑片', group: '电影', keywords: ['悬疑片', '悬疑'] },
  { name: '奇幻片', group: '电影', keywords: ['奇幻片', '奇幻'] },
  { name: '冒险片', group: '电影', keywords: ['冒险片', '冒险'] },
  { name: '武侠片', group: '电影', keywords: ['武侠片', '武侠'] },
  { name: '动画片', group: '电影', keywords: ['动画片', '动画电影', '动漫电影'] },
  { name: '灾难片', group: '电影', keywords: ['灾难片', '灾难'] },
  { name: '历史片', group: '电影', keywords: ['历史片', '历史'] },
  { name: '传记片', group: '电影', keywords: ['传记片', '传记'] },
  // 电视剧
  { name: '国产剧', group: '电视剧', keywords: ['国产剧', '内地剧', '大陆剧'] },
  { name: '港台剧', group: '电视剧', keywords: ['港台剧', '香港剧', '台湾剧', '港澳剧', '港剧', '台剧'] },
  { name: '日韩剧', group: '电视剧', keywords: ['日韩剧', '韩国剧', '日本剧', '韩剧', '日剧'] },
  { name: '欧美剧', group: '电视剧', keywords: ['欧美剧', '美剧', '英剧'] },
  { name: '泰剧', group: '电视剧', keywords: ['泰剧', '泰国剧', '马泰剧'] },
  { name: '海外剧', group: '电视剧', keywords: ['海外剧'] },
  // 动漫
  { name: '国产动漫', group: '动漫', keywords: ['国产动漫', '国漫', '国产动画'] },
  { name: '日本动漫', group: '动漫', keywords: ['日本动漫', '日漫', '日本动画', '日韩动漫'] },
  { name: '欧美动漫', group: '动漫', keywords: ['欧美动漫', '欧美动画'] },
  { name: '动漫', group: '动漫', keywords: ['动漫', '动漫片'] },
  // 其他
  { name: '综艺', group: '综艺', keywords: ['综艺', '真人秀'] },
  { name: '纪录片', group: '纪录片', keywords: ['纪录片', '纪录'] },
  { name: '短剧', group: '短剧', keywords: ['短剧'] },
  { name: '体育', group: '体育', keywords: ['体育'] },
];

export const CATEGORY_GROUPS: { group: string; categories: string[] }[] =
  (() => {
    const groups: { group: string; categories: string[] }[] = [];
    for (const cat of CANONICAL_CATEGORIES) {
      const g = groups.find((x) => x.group === cat.group);
      if (g) g.categories.push(cat.name);
      else groups.push({ group: cat.group, categories: [cat.name] });
    }
    return groups;
  })();
