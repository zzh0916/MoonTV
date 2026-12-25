/* eslint-disable @typescript-eslint/no-explicit-any, no-console, @typescript-eslint/no-non-null-assertion */

import { getStorage } from '@/lib/db';
import {
  deleteEdgeCache,
  getEdgeCache,
  setEdgeCache,
} from '@/lib/edge-cache';

import { AdminConfig } from './admin.types';
import { fetchRemoteConfig } from './config-remote';
import runtimeConfig from './runtime';

const CONFIG_CACHE_KEY = 'admin:config:v1';
const CONFIG_CACHE_TTL_SEC = 60;

export async function invalidateConfigCache(): Promise<void> {
  cachedConfig = undefined as unknown as AdminConfig;
  await deleteEdgeCache(CONFIG_CACHE_KEY);
}

export interface ApiSite {
  key: string;
  api: string;
  name: string;
  detail?: string;
}

interface ConfigFileStruct {
  cache_time?: number;
  api_site: {
    [key: string]: ApiSite;
  };
  custom_category?: {
    name?: string;
    type: 'movie' | 'tv';
    query: string;
  }[];
}

export const API_CONFIG = {
  search: {
    path: '?ac=videolist&wd=',
    pagePath: '?ac=videolist&wd={query}&pg={page}',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: 'application/json',
    },
  },
  detail: {
    path: '?ac=videolist&ids=',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: 'application/json',
    },
  },
};

// 在模块加载时根据环境决定配置来源
let fileConfig: ConfigFileStruct;
let cachedConfig: AdminConfig;

// 配置订阅（CONFIG_URL）：远程拉取 config.json 格式配置，失败回退内置配置。
// TTL 取远程配置的 cache_time（秒），夹在 10 分钟到 24 小时之间。
let remoteConfigCache: { data: ConfigFileStruct; fetchedAt: number } | null =
  null;
let configBuiltAt = 0;

function remoteConfigTtlMs(data: ConfigFileStruct): number {
  const ttl = (data.cache_time || 3600) * 1000;
  return Math.min(Math.max(ttl, 600_000), 86_400_000);
}

async function loadFileConfig(): Promise<ConfigFileStruct> {
  if (process.env.DOCKER_ENV === 'true') {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const _require = eval('require') as NodeRequire;
    const fs = _require('fs') as typeof import('fs');
    const path = _require('path') as typeof import('path');

    const configPath = path.join(process.cwd(), 'config.json');
    const raw = fs.readFileSync(configPath, 'utf-8');
    console.log('load dynamic config success');
    return JSON.parse(raw) as ConfigFileStruct;
  }

  const configUrl = process.env.CONFIG_URL;
  if (configUrl) {
    const now = Date.now();
    if (
      remoteConfigCache &&
      now - remoteConfigCache.fetchedAt <
        remoteConfigTtlMs(remoteConfigCache.data)
    ) {
      return remoteConfigCache.data;
    }
    const remote = await fetchRemoteConfig(configUrl);
    if (remote) {
      remoteConfigCache = {
        data: remote as ConfigFileStruct,
        fetchedAt: now,
      };
      console.log(
        `load remote config success: ${Object.keys(remote.api_site).length} sources`
      );
      return remoteConfigCache.data;
    }
    console.warn('load remote config failed, fallback to bundled config');
    if (remoteConfigCache) return remoteConfigCache.data;
  }

  // 默认使用编译时生成的配置
  return runtimeConfig as unknown as ConfigFileStruct;
}

function isConfigStale(): boolean {
  if (!process.env.CONFIG_URL) return false;
  if (!remoteConfigCache) return true;
  return (
    Date.now() - configBuiltAt >= remoteConfigTtlMs(remoteConfigCache.data)
  );
}

async function initConfig(force = false) {
  if (cachedConfig && !force) {
    return;
  }

  fileConfig = await loadFileConfig();
  configBuiltAt = Date.now();
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType !== 'localstorage') {
    // 数据库存储，读取并补全管理员配置
    const storage = getStorage();

    try {
      // 尝试从数据库获取管理员配置
      let adminConfig: AdminConfig | null = null;
      if (storage && typeof (storage as any).getAdminConfig === 'function') {
        adminConfig = await (storage as any).getAdminConfig();
      }

      // 获取所有用户名，用于补全 Users
      let userNames: string[] = [];
      if (storage && typeof (storage as any).getAllUsers === 'function') {
        try {
          userNames = await (storage as any).getAllUsers();
        } catch (e) {
          console.error('获取用户列表失败:', e);
        }
      }

      // 从文件中获取源信息，用于补全源
      const apiSiteEntries = Object.entries(fileConfig.api_site);
      const customCategories = fileConfig.custom_category || [];

      if (adminConfig) {
        // 补全 SourceConfig
        const sourceConfigMap = new Map(
          (adminConfig.SourceConfig || []).map((s) => [s.key, s])
        );

        apiSiteEntries.forEach(([key, site]) => {
          sourceConfigMap.set(key, {
            key,
            name: site.name,
            api: site.api,
            detail: site.detail,
            from: 'config',
            disabled: false,
          });
        });

        // 将 Map 转换回数组
        adminConfig.SourceConfig = Array.from(sourceConfigMap.values());

        // 检查现有源是否在 fileConfig.api_site 中，如果不在则标记为 custom
        const apiSiteKeys = new Set(apiSiteEntries.map(([key]) => key));
        adminConfig.SourceConfig.forEach((source) => {
          if (!apiSiteKeys.has(source.key)) {
            source.from = 'custom';
          }
        });

        // 确保 CustomCategories 被初始化
        if (!adminConfig.CustomCategories) {
          adminConfig.CustomCategories = [];
        }

        // 补全 CustomCategories
        const customCategoriesMap = new Map(
          adminConfig.CustomCategories.map((c) => [c.query + c.type, c])
        );

        customCategories.forEach((category) => {
          customCategoriesMap.set(category.query + category.type, {
            name: category.name,
            type: category.type,
            query: category.query,
            from: 'config',
            disabled: false,
          });
        });

        // 检查现有 CustomCategories 是否在 fileConfig.custom_category 中，如果不在则标记为 custom
        const customCategoriesKeys = new Set(
          customCategories.map((c) => c.query + c.type)
        );
        customCategoriesMap.forEach((category) => {
          if (!customCategoriesKeys.has(category.query + category.type)) {
            category.from = 'custom';
          }
        });

        // 将 Map 转换回数组
        adminConfig.CustomCategories = Array.from(customCategoriesMap.values());

        const existedUsers = new Set(
          (adminConfig.UserConfig.Users || []).map((u) => u.username)
        );
        userNames.forEach((uname) => {
          if (!existedUsers.has(uname)) {
            adminConfig!.UserConfig.Users.push({
              username: uname,
              role: 'user',
            });
          }
        });
        // 站长
        const ownerUser = process.env.USERNAME;
        if (ownerUser) {
          adminConfig!.UserConfig.Users = adminConfig!.UserConfig.Users.filter(
            (u) => u.username !== ownerUser
          );
          adminConfig!.UserConfig.Users.unshift({
            username: ownerUser,
            role: 'owner',
          });
        }
      } else {
        // 数据库中没有配置，创建新的管理员配置
        let allUsers = userNames.map((uname) => ({
          username: uname,
          role: 'user',
        }));
        const ownerUser = process.env.USERNAME;
        if (ownerUser) {
          allUsers = allUsers.filter((u) => u.username !== ownerUser);
          allUsers.unshift({
            username: ownerUser,
            role: 'owner',
          });
        }
        adminConfig = {
          SiteConfig: {
            SiteName: process.env.SITE_NAME || '光影小屋',
            Announcement:
              process.env.ANNOUNCEMENT ||
              '本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。',
            SearchDownstreamMaxPage:
              Number(process.env.NEXT_PUBLIC_SEARCH_MAX_PAGE) || 5,
            SiteInterfaceCacheTime: fileConfig.cache_time || 7200,
            ImageProxy: process.env.NEXT_PUBLIC_IMAGE_PROXY || '',
            DoubanProxy: process.env.NEXT_PUBLIC_DOUBAN_PROXY || '',
            DisableYellowFilter:
              process.env.NEXT_PUBLIC_DISABLE_YELLOW_FILTER === 'true',
          },
          UserConfig: {
            AllowRegister: process.env.NEXT_PUBLIC_ENABLE_REGISTER === 'true',
            Users: allUsers as any,
          },
          SourceConfig: apiSiteEntries.map(([key, site]) => ({
            key,
            name: site.name,
            api: site.api,
            detail: site.detail,
            from: 'config',
            disabled: false,
          })),
          CustomCategories: customCategories.map((category) => ({
            name: category.name,
            type: category.type,
            query: category.query,
            from: 'config',
            disabled: false,
          })),
        };
      }

      // 写回数据库（更新/创建）
      if (storage && typeof (storage as any).setAdminConfig === 'function') {
        await (storage as any).setAdminConfig(adminConfig);
      }

      // 更新缓存
      cachedConfig = adminConfig;
    } catch (err) {
      console.error('加载管理员配置失败:', err);
    }
  } else {
    // 本地存储直接使用文件配置
    cachedConfig = {
      SiteConfig: {
        SiteName: process.env.SITE_NAME || '光影小屋',
        Announcement:
          process.env.ANNOUNCEMENT ||
          '本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。',
        SearchDownstreamMaxPage:
          Number(process.env.NEXT_PUBLIC_SEARCH_MAX_PAGE) || 5,
        SiteInterfaceCacheTime: fileConfig.cache_time || 7200,
        ImageProxy: process.env.NEXT_PUBLIC_IMAGE_PROXY || '',
        DoubanProxy: process.env.NEXT_PUBLIC_DOUBAN_PROXY || '',
        DisableYellowFilter:
          process.env.NEXT_PUBLIC_DISABLE_YELLOW_FILTER === 'true',
      },
      UserConfig: {
        AllowRegister: process.env.NEXT_PUBLIC_ENABLE_REGISTER === 'true',
        Users: [],
      },
      SourceConfig: Object.entries(fileConfig.api_site).map(([key, site]) => ({
        key,
        name: site.name,
        api: site.api,
        detail: site.detail,
        from: 'config',
        disabled: false,
      })),
      CustomCategories:
        fileConfig.custom_category?.map((category) => ({
          name: category.name,
          type: category.type,
          query: category.query,
          from: 'config',
          disabled: false,
        })) || [],
    } as AdminConfig;
  }
}

export async function getConfig(): Promise<AdminConfig> {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (process.env.DOCKER_ENV === 'true' || storageType === 'localstorage') {
    await initConfig(isConfigStale());
    return cachedConfig;
  }
  // 非 docker 环境且 DB 存储，优先走短期边缘缓存，未命中再查 DB
  const cachedEdge = await getEdgeCache<AdminConfig>(CONFIG_CACHE_KEY);
  let adminConfig: AdminConfig | null = cachedEdge;
  if (!adminConfig) {
    const storage = getStorage();
    if (storage && typeof (storage as any).getAdminConfig === 'function') {
      adminConfig = await (storage as any).getAdminConfig();
    }
  }
  if (adminConfig) {
    if (!adminConfig.SiteConfig) {
      adminConfig.SiteConfig = {} as AdminConfig['SiteConfig'];
    }
    if (!adminConfig.UserConfig) {
      adminConfig.UserConfig = {
        AllowRegister: process.env.NEXT_PUBLIC_ENABLE_REGISTER === 'true',
        Users: [],
      };
    }
    if (!Array.isArray(adminConfig.UserConfig.Users)) {
      adminConfig.UserConfig.Users = [];
    }
    if (!adminConfig.CustomCategories) {
      adminConfig.CustomCategories = [];
    }

    // 仅在 DB 字段缺失时回退环境变量，保留管理员在后台保存的设置
    adminConfig.SiteConfig.SiteName =
      adminConfig.SiteConfig.SiteName ?? (process.env.SITE_NAME || '光影小屋');
    adminConfig.SiteConfig.Announcement =
      adminConfig.SiteConfig.Announcement ??
      (process.env.ANNOUNCEMENT ||
        '本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。');
    adminConfig.SiteConfig.SearchDownstreamMaxPage =
      adminConfig.SiteConfig.SearchDownstreamMaxPage ??
      (Number(process.env.NEXT_PUBLIC_SEARCH_MAX_PAGE) || 5);
    adminConfig.SiteConfig.SiteInterfaceCacheTime =
      adminConfig.SiteConfig.SiteInterfaceCacheTime ??
      (fileConfig?.cache_time || 7200);
    adminConfig.SiteConfig.ImageProxy =
      adminConfig.SiteConfig.ImageProxy ??
      (process.env.NEXT_PUBLIC_IMAGE_PROXY || '');
    adminConfig.SiteConfig.DoubanProxy =
      adminConfig.SiteConfig.DoubanProxy ??
      (process.env.NEXT_PUBLIC_DOUBAN_PROXY || '');
    adminConfig.SiteConfig.DisableYellowFilter =
      adminConfig.SiteConfig.DisableYellowFilter ??
      process.env.NEXT_PUBLIC_DISABLE_YELLOW_FILTER === 'true';
    adminConfig.UserConfig.AllowRegister =
      adminConfig.UserConfig.AllowRegister ??
      process.env.NEXT_PUBLIC_ENABLE_REGISTER === 'true';

    // 合并文件中的源信息（支持 CONFIG_URL 远程订阅）
    fileConfig = await loadFileConfig();
    const apiSiteEntries = Object.entries(fileConfig.api_site);
    const sourceConfigMap = new Map(
      (adminConfig.SourceConfig || []).map((s) => [s.key, s])
    );

    apiSiteEntries.forEach(([key, site]) => {
      const existingSource = sourceConfigMap.get(key);
      if (existingSource) {
        // 如果已存在，只覆盖 name、api、detail 和 from
        existingSource.name = site.name;
        existingSource.api = site.api;
        existingSource.detail = site.detail;
        existingSource.from = 'config';
      } else {
        // 如果不存在，创建新条目
        sourceConfigMap.set(key, {
          key,
          name: site.name,
          api: site.api,
          detail: site.detail,
          from: 'config',
          disabled: false,
        });
      }
    });

    // 检查现有源是否在 fileConfig.api_site 中，如果不在则标记为 custom
    const apiSiteKeys = new Set(apiSiteEntries.map(([key]) => key));
    sourceConfigMap.forEach((source) => {
      if (!apiSiteKeys.has(source.key)) {
        source.from = 'custom';
      }
    });

    // 将 Map 转换回数组
    adminConfig.SourceConfig = Array.from(sourceConfigMap.values());

    // 合并 CustomCategories，保留已有自定义分类与 disabled 状态
    const customCategories = fileConfig.custom_category || [];
    const customCatMap = new Map(
      adminConfig.CustomCategories.map((c) => [`${c.query}:${c.type}`, c])
    );
    const configCatKeys = new Set(
      customCategories.map((c) => `${c.query}:${c.type}`)
    );
    customCategories.forEach((category) => {
      const key = `${category.query}:${category.type}`;
      const existing = customCatMap.get(key);
      if (existing) {
        existing.name = category.name;
        existing.from = 'config';
      } else {
        customCatMap.set(key, {
          name: category.name,
          type: category.type,
          query: category.query,
          from: 'config',
          disabled: false,
        });
      }
    });
    customCatMap.forEach((cat) => {
      if (!configCatKeys.has(`${cat.query}:${cat.type}`)) {
        cat.from = 'custom';
      }
    });
    adminConfig.CustomCategories = Array.from(customCatMap.values());

    const ownerUser = process.env.USERNAME || '';
    // 检查配置中的站长用户是否和 USERNAME 匹配，如果不匹配则降级为普通用户
    let containOwner = false;
    adminConfig.UserConfig.Users.forEach((user) => {
      if (user.username !== ownerUser && user.role === 'owner') {
        user.role = 'user';
      }
      if (user.username === ownerUser) {
        containOwner = true;
        user.role = 'owner';
      }
    });

    // 如果不在则添加
    if (ownerUser && !containOwner) {
      adminConfig.UserConfig.Users.unshift({
        username: ownerUser,
        role: 'owner',
      });
    }
    cachedConfig = adminConfig;
    if (!cachedEdge) {
      await setEdgeCache(CONFIG_CACHE_KEY, adminConfig, CONFIG_CACHE_TTL_SEC);
    }
  } else {
    // DB 无配置，执行一次初始化
    await initConfig();
  }
  return cachedConfig;
}

export async function resetConfig() {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  const storage = getStorage();
  // 获取所有用户名，用于补全 Users
  let userNames: string[] = [];
  if (storage && typeof (storage as any).getAllUsers === 'function') {
    try {
      userNames = await (storage as any).getAllUsers();
    } catch (e) {
      console.error('获取用户列表失败:', e);
    }
  }

  fileConfig = await loadFileConfig();
  configBuiltAt = Date.now();

  const apiSiteEntries = Object.entries(fileConfig.api_site);
  const customCategories = fileConfig.custom_category || [];
  let allUsers = userNames.map((uname) => ({
    username: uname,
    role: 'user',
  }));
  const ownerUser = process.env.USERNAME;
  if (ownerUser) {
    allUsers = allUsers.filter((u) => u.username !== ownerUser);
    allUsers.unshift({
      username: ownerUser,
      role: 'owner',
    });
  }
  const adminConfig = {
    SiteConfig: {
      SiteName: process.env.SITE_NAME || '光影小屋',
      Announcement:
        process.env.ANNOUNCEMENT ||
        '本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。',
      SearchDownstreamMaxPage:
        Number(process.env.NEXT_PUBLIC_SEARCH_MAX_PAGE) || 5,
      SiteInterfaceCacheTime: fileConfig.cache_time || 7200,
      ImageProxy: process.env.NEXT_PUBLIC_IMAGE_PROXY || '',
      DoubanProxy: process.env.NEXT_PUBLIC_DOUBAN_PROXY || '',
      DisableYellowFilter:
        process.env.NEXT_PUBLIC_DISABLE_YELLOW_FILTER === 'true',
    },
    UserConfig: {
      AllowRegister: process.env.NEXT_PUBLIC_ENABLE_REGISTER === 'true',
      Users: allUsers as any,
    },
    SourceConfig: apiSiteEntries.map(([key, site]) => ({
      key,
      name: site.name,
      api: site.api,
      detail: site.detail,
      from: 'config',
      disabled: false,
    })),
    CustomCategories:
      storageType !== 'localstorage'
        ? customCategories?.map((category) => ({
            name: category.name,
            type: category.type,
            query: category.query,
            from: 'config',
            disabled: false,
          })) || []
        : [],
  } as AdminConfig;

  if (storage && typeof (storage as any).setAdminConfig === 'function') {
    await (storage as any).setAdminConfig(adminConfig);
  }
  await invalidateConfigCache();
  if (cachedConfig == null) {
    // serverless 环境，直接使用 adminConfig
    cachedConfig = adminConfig;
  }
  cachedConfig.SiteConfig = adminConfig.SiteConfig;
  cachedConfig.UserConfig = adminConfig.UserConfig;
  cachedConfig.SourceConfig = adminConfig.SourceConfig;
  cachedConfig.CustomCategories = adminConfig.CustomCategories;
}

export async function getCacheTime(): Promise<number> {
  const config = await getConfig();
  return config.SiteConfig.SiteInterfaceCacheTime || 7200;
}

export async function getAvailableApiSites(): Promise<ApiSite[]> {
  const config = await getConfig();
  return config.SourceConfig.filter((s) => !s.disabled).map((s) => ({
    key: s.key,
    name: s.name,
    api: s.api,
    detail: s.detail,
  }));
}
