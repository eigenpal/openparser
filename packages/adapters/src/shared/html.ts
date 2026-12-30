/** Tags a document can contain. `<` and `>` are also ordinary characters: "if < 5 kg or > 90 kg". */
export const HTML_TAG =
  /<\/?(?:a|abbr|article|aside|b|big|blockquote|body|br|button|caption|center|cite|code|col|colgroup|dd|del|details|div|dl|dt|em|figcaption|figure|font|footer|form|h[1-6]|head|header|hr|html|i|img|input|ins|kbd|label|li|main|mark|math|mfrac|mi|mn|mo|mrow|msqrt|msub|msubsup|msup|mtext|ol|option|p|pre|q|s|section|select|small|span|strike|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|tr|tt|u|ul|var)(?:\s+(?:[a-z][\w:-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+)|(?:border|checked|disabled|hidden|nowrap|open|required|reversed|scope)(?=[\s/>])))*\s*\/?>/gi;

export const HTML_COMMENT = /<!--(?:(?!-->)[\s\S]){0,1000}-->/g;
