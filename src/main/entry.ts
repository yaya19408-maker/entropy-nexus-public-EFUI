import { argOf, COVER_ARG, PROBE_ARG } from './update/link';

// 同一個執行檔的兩種身分:帶更新參數時只顯示更新畫面,不載入主控台
if (argOf(COVER_ARG)) void import('./update/cover');
else if (argOf(PROBE_ARG)) void import('./update/probe');
else void import('./index');
