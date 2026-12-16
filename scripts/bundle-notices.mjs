import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist/licenses', { recursive: true });
copyFileSync('node_modules/three/LICENSE', 'dist/licenses/three-LICENSE.txt');
copyFileSync('README.md', 'dist/README.md');
copyFileSync('CREDITS.md', 'dist/CREDITS.md');
