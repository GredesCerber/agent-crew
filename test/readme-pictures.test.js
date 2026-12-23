// The READMEs load their pictures from main by full address, because the npm page shows them too. A wrong name would only
// be seen after a merge, so the files are checked here. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const RAW = 'https://raw.githubusercontent.com/GredesCerber/agent-crew/main/';
const pictures = (file) => [...read(file).matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g)].map(([, alt, url]) => ({ alt, url })).filter((p) => p.url.includes('docs/images/'));

for (const file of ['README.md', 'README.ru.md']) {
  test(`${file}: every picture exists, has a full address, a description and its own language`, () => {
    const found = pictures(file);
    assert.ok(found.length >= 3);
    for (const { alt, url } of found) {
      assert.ok(url.startsWith(RAW), `${url}: the npm page needs the full address`);
      const svg = read(url.slice(RAW.length));
      assert.match(svg.trim(), /^<svg [\s\S]*<title[\s\S]*<\/svg>$/, url);
      assert.ok(alt.length > 40, `${url}: what a person who does not see it hears`);
      assert.equal(/[а-яё]/i.test(alt), file.includes('.ru.'), `${url}: the description is in the language of the README`);
      if (!url.endsWith('/tour.svg')) assert.equal(/[а-яё]/i.test(svg), file.includes('.ru.'), `${url}: the text in the picture too`);
    }
  });
}

test('both READMEs show the same pictures', () => {
  assert.deepEqual(pictures('README.ru.md').map((p) => p.url.replace('.ru.svg', '.svg')), pictures('README.md').map((p) => p.url));
});
