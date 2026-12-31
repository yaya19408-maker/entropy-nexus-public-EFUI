import { copyFileSync, existsSync, readFileSync } from 'node:fs';

/** 把讀不懂的檔案另存成 <檔名>.broken(已有不同內容的備份時加 -2、-3),原內容不會因為之後的寫入而消失。 */
export function keepBrokenCopy(file: string): void {
  const data = readFileSync(file);
  for (let n = 1; ; n++) {
    const dst = n === 1 ? `${file}.broken` : `${file}.broken-${n}`;
    if (!existsSync(dst)) { copyFileSync(file, dst); return; }
    if (readFileSync(dst).equals(data)) return;
  }
}

/** 檔案內容是不是一個 JSON 物件(登記表的格式)。 */
export function isJsonObject(file: string): boolean {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return !!v && typeof v === 'object' && !Array.isArray(v);
  } catch {
    return false;
  }
}
