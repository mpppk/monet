/**
 * 本文の画像のうち、表示しても外部に通信しないもの。
 *
 * - `data:image/…`: 埋め込みの画像
 * - `streamdown:…`: Streamdown がストリーミング中の書きかけの画像に使うプレースホルダ
 */
export const isInlineImageSrc = (src: string): boolean =>
  /^data:image\/(?:webp|png|jpeg|gif|avif);base64,[a-z0-9+/]+={0,2}$/i.test(
    src,
  ) || src.startsWith("streamdown:");
