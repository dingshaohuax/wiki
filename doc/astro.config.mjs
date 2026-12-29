// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightThemeRapide from 'starlight-theme-rapide';

// 本地预览也使用项目子路径，发布时以 GitHub Pages 返回的地址为准。
const pages = new URL(process.env.PAGES_BASE_URL || 'https://dingshaohuax.github.io/wiki/');

export default defineConfig({
  site: pages.origin,
  base: pages.pathname,
  trailingSlash: 'always',
  publicDir: '../frontend/public',
  devToolbar: { enabled: false },
  integrations: [
    starlight({
      title: 'Wiki 文档',
      description: '自托管 Markdown 知识库 Wiki 的使用、部署和开发指南。',
      logo: { src: '../frontend/public/logo.svg' },
      favicon: '/logo.svg',
      disable404Route: true,
      defaultLocale: 'zh-CN',
      locales: { root: { label: '简体中文', lang: 'zh-CN' } },
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/dingshaohuax/wiki' }],
      components: { Hero: './src/components/home-hero.astro' },
      sidebar: [
        { label: '开始使用', items: ['getting-started', 'guide/reading', 'guide/account'] },
        {
          label: '写作与管理',
          items: ['guide/writing', 'guide/permissions', 'guide/blocks', 'guide/assets', 'guide/transfer', 'guide/comments'],
        },
        {
          label: '部署与维护',
          items: ['deployment', 'deployment/maintenance', 'deployment/artalk', 'deployment/native'],
        },
        { label: '开发参考', items: ['development/architecture', 'development/build', 'development/seo'] },
      ],
      plugins: [starlightThemeRapide()],
      customCss: ['./src/styles/custom.css'],
    }),
  ],
});
