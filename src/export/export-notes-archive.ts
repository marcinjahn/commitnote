import type { NotesSnapshot } from "../sync/sync-engine";
import {
  type ArchiveDelivery,
  type ArchiveDownload,
  deliverArchive,
} from "./deliver-archive";
import type { ReadImagePayload } from "../images/image-resolver";
import { exportFileName } from "./export-file-name";
import { buildNotesArchive } from "./notes-archive";

async function browserDownload(file: File): ReturnType<ArchiveDownload> {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return "downloaded";
}

export interface NotesArchiveExport {
  readonly delivery: ArchiveDelivery;
  readonly leftOutNotes: number;
}

export async function exportNotesArchive(
  snapshot: NotesSnapshot,
  options: { download?: ArchiveDownload; readImage?: ReadImagePayload } = {},
): Promise<NotesArchiveExport> {
  const now = new Date();
  const { bytes, leftOutNotes } = await buildNotesArchive(
    snapshot.tree.root,
    snapshot.readNote,
    now,
    options.readImage,
  );
  const file = new File([bytes], exportFileName(now), {
    type: "application/zip",
  });
  const delivery = await deliverArchive(file, {
    coarsePointer: matchMedia("(pointer: coarse)").matches,
    canShare:
      typeof navigator.canShare === "function"
        ? navigator.canShare.bind(navigator)
        : undefined,
    share:
      typeof navigator.share === "function"
        ? navigator.share.bind(navigator)
        : undefined,
    download: options.download ?? browserDownload,
  });
  return { delivery, leftOutNotes };
}
