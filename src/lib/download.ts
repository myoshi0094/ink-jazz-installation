/** ブラウザにファイルとして保存させる */
export const downloadBlob = (blob: Blob, name: string): void => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const downloadText = (text: string, name: string, type: string): void =>
  downloadBlob(new Blob([text], { type: `${type};charset=utf-8` }), name);

/** ファイル名に付ける日時（例: 20261103084512） */
export const stamp = (): string => new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
