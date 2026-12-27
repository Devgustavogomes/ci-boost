import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { CONFIG_FILE } from '../config.ts';

const TEMPLATES_URL = new URL('../../templates/', import.meta.url);

const DESTINATION_BY_TEMPLATE = {
  'config.json': CONFIG_FILE,
  'ci.yml': '.github/workflows/ci-boost.yml',
  'resume.yml': '.github/workflows/ci-boost-resume.yml',
};

export function init(): void {
  for (const [template, destination] of Object.entries(DESTINATION_BY_TEMPLATE)) {
    if (existsSync(destination)) {
      console.log(`Kept: ${destination}`);
      continue;
    }

    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(new URL(template, TEMPLATES_URL), destination);
    console.log(`Created: ${destination}`);
  }
}
