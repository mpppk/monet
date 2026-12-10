import { useState } from "react";
import type { ChatUIMessage } from "../../chat/chat-service.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

type FilePart = Extract<ChatUIMessage["parts"][number], { type: "file" }>;

export const imagePartsOf = (message: ChatUIMessage): FilePart[] =>
  message.parts.filter(
    (part): part is FilePart =>
      part.type === "file" && part.mediaType.startsWith("image/"),
  );

/** 発話に添付した画像。クリックで拡大する。 */
export const MessageImages = ({ images }: { images: FilePart[] }) =>
  images.length === 0 ? null : (
    <div className="flex flex-wrap justify-end gap-2">
      {images.map((image, i) => (
        <ImagePreview
          // biome-ignore lint/suspicious/noArrayIndexKey: パーツの順番は変わらない
          key={i}
          image={image}
          thumbnailClassName="max-h-48 max-w-64 object-contain"
        />
      ))}
    </div>
  );

/** 添付画像のサムネイルと拡大表示。送信前と送信後で共通。 */
export const ImagePreview = ({
  image,
  thumbnailClassName,
}: {
  image: { url: string; filename?: string | undefined };
  thumbnailClassName: string;
}) => {
  const [open, setOpen] = useState(false);
  const title = image.filename ?? "画像";
  const alt = image.filename ?? "添付した画像";
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={title}
      className="max-w-[90vw]"
      trigger={
        <button
          type="button"
          aria-label={`画像を拡大（${title}）`}
          className="block overflow-hidden rounded-lg border focus-visible:outline-2 focus-visible:outline-ring"
        >
          <img src={image.url} alt={alt} className={thumbnailClassName} />
        </button>
      }
    >
      {open && (
        <img
          src={image.url}
          alt={alt}
          className="max-h-[min(80dvh,calc(100dvh-10rem))] w-auto justify-self-center object-contain"
        />
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>
          閉じる
        </Button>
      </DialogFooter>
    </Dialog>
  );
};
