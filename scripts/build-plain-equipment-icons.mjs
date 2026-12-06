// 產生工程圖點位用的透明背景設備圖示：assets/equipment-icons/types/plain/<key>.svg。
// 來源為 assets/equipment-icons/types/<key>.svg（翡翠綠玻璃底板版本），只移除底板並放大設備本體，
// 設備圖形、顏色與陰影不變。修改來源圖示後執行：node scripts/build-plain-equipment-icons.mjs
import {readdirSync, readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const PLATE_START = '<rect x="3" y="3" width="90" height="90" rx="20" fill="url(#t)"/>';
const GLYPH_START = '<g filter="url(#s)"><g transform="translate(48 49) scale(.8) translate(-48 -48)">';
const PLAIN_GLYPH = '<g filter="url(#s)"><g transform="translate(48 48) scale(.96) translate(-48 -48)">';

export function plainEquipmentIcon(svg) {
  const plate = svg.indexOf(PLATE_START), glyph = svg.indexOf(GLYPH_START);
  if (plate < 0 || glyph < plate) throw new Error('圖示格式不符：找不到底板或設備圖形。');
  return svg.slice(0, plate) + PLAIN_GLYPH + svg.slice(glyph + GLYPH_START.length);
}

export const iconDir = new URL('../assets/equipment-icons/types/', import.meta.url);
export const plainDir = new URL('plain/', iconDir);
export const iconFiles = () => readdirSync(iconDir).filter(name => name.endsWith('.svg')).sort();

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(plainDir, {recursive: true});
  for (const name of iconFiles()) writeFileSync(new URL(name, plainDir), plainEquipmentIcon(readFileSync(new URL(name, iconDir), 'utf8')));
  console.log(`已產生 ${iconFiles().length} 個透明背景圖示。`);
}
