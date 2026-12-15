#!/usr/bin/env node
// Regenerate GUIDE.md and GUIDE.it.md with current hub state.
//   node scripts/guide.mjs [--check] [--stdout] [--machine] [--quiet] [--lang en|it]
//   --check    dry run: exits with 1 if guide is outdated
//   --stdout   prints guide instead of writing to disk (with --machine includes this computer's state)
import fs from 'node:fs';
import { HUB_ROOT, parseArgs } from './lib/util.mjs';
import { GUIDE_FILE_EN, GUIDE_FILE_IT, guideFilePath, refreshGuide, renderGuide } from './lib/guide.mjs';
import { hubLanguage, tFor } from './lib/i18n.mjs';

const t = tFor(HUB_ROOT);
const { flags } = parseArgs(process.argv.slice(2), {
  boolean: ['check', 'stdout', 'machine', 'quiet'],
  string: ['lang'],
});

const lang = flags.lang || null;

if (flags.stdout) {
  process.stdout.write(renderGuide(HUB_ROOT, { machine: Boolean(flags.machine), lang: lang || hubLanguage(HUB_ROOT) }));
} else if (flags.check) {
  const langs = lang ? [lang] : ['en', 'it'];
  let allGood = true;
  for (const l of langs) {
    const file = guideFilePath(HUB_ROOT, l);
    const fresh = renderGuide(HUB_ROOT, { lang: l });
    const same = fs.existsSync(file) && fs.readFileSync(file, 'utf8') === fresh;
    if (!same) allGood = false;
  }
  const relFile = lang === 'it' ? GUIDE_FILE_IT : GUIDE_FILE_EN;
  if (!flags.quiet) console.log(allGood ? t('guide.upToDate', { file: relFile }) : t('guide.outdated', { file: relFile }));
  process.exit(allGood ? 0 : 1);
} else {
  const { changed } = refreshGuide(HUB_ROOT, { lang });
  const relFile = lang === 'it' ? GUIDE_FILE_IT : GUIDE_FILE_EN;
  if (!flags.quiet) console.log(changed ? t('guide.updated', { file: relFile }) : t('guide.alreadyUpToDate', { file: relFile }));
}
