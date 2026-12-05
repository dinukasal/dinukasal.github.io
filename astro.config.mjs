import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Match the ids the old generators wrote so shared #links keep working: Python-Markdown by default,
// pandoc for posts with `ids: pandoc` in frontmatter. Tables also get the scroll wrapper.
const slugifiers = {
  python: (t) => t.normalize('NFKD').replace(/[^\x00-\x7F]/g, '').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/[-\s]+/g, '-'),
  pandoc: (t) => t.trim().replace(/[^\p{L}\p{N}_.\-\s]/gu, '').replace(/\s+/g, '-').toLowerCase().replace(/^[^\p{L}]+/u, '') || 'section',
};
const textOf = (n) => n.type === 'text' ? n.value : (n.children || []).map(textOf).join('');
function rehypeLegacy() {
  return (tree, file) => {
    const style = file.data.astro?.frontmatter?.ids === 'pandoc' ? 'pandoc' : 'python';
    const slugify = slugifiers[style], sep = style === 'pandoc' ? '-' : '_';
    const seen = {};
    const walk = (node) => (node.children || []).forEach((child, i) => {
      if (child.type !== 'element') return;
      if (/^h[1-6]$/.test(child.tagName)) {
        const base = slugify(textOf(child));
        child.properties.id = seen[base] ? `${base}${sep}${seen[base]}` : base;
        seen[base] = (seen[base] || 0) + 1;
      }
      if (child.tagName === 'table') {
        node.children[i] = { type: 'element', tagName: 'div', properties: { className: ['table-wrap'] }, children: [child] };
        return;
      }
      walk(child);
    });
    walk(tree);
  };
}

export default defineConfig({
  site: 'https://dinuka.blog',
  build: { format: 'file' }, // keep /research/x.html URLs
  // Sitemap drops the .html that build.format 'file' serves, so put it back.
  integrations: [sitemap({ serialize: (item) => ({ ...item, url: item.url.endsWith('/') ? item.url : `${item.url}.html` }) })],
  markdown: { syntaxHighlight: false, smartypants: false, rehypePlugins: [rehypeLegacy] },
});
