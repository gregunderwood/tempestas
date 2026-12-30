import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://tempestas.ca',
  integrations: [
    starlight({
      title: 'tempestas',
      description:
        'A greenhouse controller that runs on Raspberry Pis in your own greenhouse.',
      favicon: '/favicon.ico',
      customCss: [
        '@fontsource-variable/schibsted-grotesk',
        './src/styles/palette.css',
        './src/styles/how-to.css',
      ],
      social: [
        {
          icon: 'github',
          label: 'Source on GitHub',
          href: 'https://github.com/gregunderwood/tempestas',
        },
      ],
      sidebar: [
        {
          label: 'How-tos',
          items: [{ autogenerate: { directory: 'how-to' } }],
        },
      ],
    }),
  ],
});
