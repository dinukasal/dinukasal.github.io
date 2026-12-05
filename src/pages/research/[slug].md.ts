import { getCollection } from 'astro:content';

// Serves the "Markdown source" link: the post without its frontmatter.
export async function getStaticPaths() {
  return (await getCollection('research')).map((post) => ({ params: { slug: post.id }, props: { body: post.body } }));
}
export const GET = ({ props }) => new Response(props.body.endsWith('\n') ? props.body : props.body + '\n', { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
