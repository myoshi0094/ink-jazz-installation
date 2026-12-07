/** キー操作が、文字の入力欄に向けたものか（入力欄では Cmd/Ctrl + Z などを文字の操作に任せる） */
export const isTyping = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) {
    // つまみや選択肢は文字の入力ではない
    return !["range", "checkbox", "radio", "button", "submit", "color", "file"].includes(target.type);
  }
  return false;
};
