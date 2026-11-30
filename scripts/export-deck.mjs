import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const source = new URL('../docs/pitch-deck.html', import.meta.url);
const output = fileURLToPath(new URL('../docs/medicall-pitch-deck.pdf', import.meta.url));
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(source.href);
  await page.pdf({ path: output, preferCSSPageSize: true, printBackground: true, tagged: true });
  console.log(output);
} finally {
  await browser.close();
}
