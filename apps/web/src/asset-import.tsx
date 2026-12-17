import {
  Check,
  FolderOpen,
  ImagePlus,
  LoaderCircle,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { api, errorText, type Project } from "./api";
import {
  mediaBatches,
  droppedFiles,
  folderFiles,
  isSupported,
} from "./media-files";
import { Issue } from "./studio-ui";

async function uploadFiles(
  projectId: string,
  files: File[],
  reportProgress: (done: number) => void,
) {
  const added = new Set<string>();
  const failed: string[] = [];
  let done = 0;
  async function uploadBatch(batch: File[]) {
    try {
      const result = await api.upload(projectId, batch);
      result.forEach((asset) => added.add(asset.id));
    } catch (problem) {
      if (
        batch.length > 1 &&
        problem instanceof Error &&
        problem.message.startsWith("无法导入 ")
      ) {
        for (const file of batch) await uploadBatch([file]);
        return;
      }
      failed.push(errorText(problem));
    }
    done += batch.length;
    reportProgress(done);
  }
  for (const batch of mediaBatches(files)) await uploadBatch(batch);
  return { added, failed };
}

interface AssetImportProps {
  projectId: string;
  locked: boolean;
  onImporting: (importing: boolean) => void;
  onImported: (current: Project) => void;
}

export function AssetImport({
  projectId,
  locked,
  onImporting,
  onImported,
}: AssetImportProps) {
  const [upload, setUpload] = useState<{ done: number; total: number }>();
  const [uploadError, setUploadError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [over, setOver] = useState(false);
  const dragDepth = useRef(0);
  const importing = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  useEffect(() => {
    folder.current?.setAttribute("webkitdirectory", "");
  }, []);
  async function addFiles(load: () => File[] | Promise<File[]>) {
    if (locked || importing.current) return;
    importing.current = true;
    onImporting(true);
    setUpload({ done: 0, total: 0 });
    setUploadError("");
    setFeedback("");
    try {
      const raw = await load();
      const files = raw.filter(isSupported);
      if (!files.length) {
        setUploadError("请选择可读取的图片或视频文件。");
        return;
      }
      setUpload({ done: 0, total: files.length });
      const { added, failed } = await uploadFiles(projectId, files, (done) => {
        setUpload({ done, total: files.length });
      });
      try {
        onImported(await api.project(projectId));
      } catch (problem) {
        failed.push(errorText(problem));
      }
      const unsupported = raw.length - files.length;
      if (added.size)
        setFeedback(
          `已新增 ${added.size} 张照片${unsupported ? `，跳过 ${unsupported} 个不支持的文件` : ""}。`,
        );
      else if (!failed.length) setFeedback("这些照片已在项目中。");
      if (failed.length) setUploadError([...new Set(failed)].join("；"));
    } catch (problem) {
      setUploadError(errorText(problem));
    } finally {
      importing.current = false;
      onImporting(false);
      setUpload(undefined);
    }
  }

  async function drop(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepth.current = 0;
    setOver(false);
    await addFiles(() => droppedFiles(event.dataTransfer));
  }

  return (
    <section
      className="editor-panel upload-section"
      aria-labelledby="upload-heading"
    >
      <div className="section-heading">
        <h2 id="upload-heading">导入素材</h2>
      </div>
      <div
        className={`dropzone${over ? " drop-ready" : ""}${upload ? " uploading" : ""}`}
        onDragEnter={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          dragDepth.current++;
          if (!locked) setOver(true);
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            event.dataTransfer.dropEffect = locked ? "none" : "copy";
          }
        }}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setOver(false);
        }}
        onDrop={(event) => {
          void drop(event);
        }}
      >
        <div className="upload-icon">
          {upload ? (
            <LoaderCircle className="spin" size={25} />
          ) : (
            <Upload size={25} />
          )}
        </div>
        <h3>
          {upload
            ? upload.total
              ? `正在导入 ${upload.done} / ${upload.total}`
              : "正在读取素材"
            : "拖入照片、视频或文件夹"}
        </h3>
        <p>
          {upload
            ? "视频会自动提取清晰的关键帧。"
            : "支持多批次导入。视频会自动提取关键帧。"}
        </p>
        {upload ? (
          <progress
            aria-label="导入进度"
            max={upload.total || 1}
            value={upload.total ? upload.done : undefined}
          />
        ) : (
          <div className="upload-buttons">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={locked}
              onClick={() => input.current?.click()}
            >
              <ImagePlus size={16} /> 选择文件
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={locked}
              onClick={() => folder.current?.click()}
            >
              <FolderOpen size={16} /> 选择文件夹
            </button>
          </div>
        )}
        <input
          ref={input}
          type="file"
          accept="image/*,video/*,.mkv,.avi,.mts"
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            if (files.length) void addFiles(() => files);
          }}
        />
        <input
          ref={folder}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            const files = folderFiles(event.target.files);
            event.target.value = "";
            if (files.length) void addFiles(() => files);
          }}
        />
      </div>
      {feedback && (
        <p className="import-feedback" role="status">
          <Check size={16} />
          {feedback}
        </p>
      )}
      {uploadError && <Issue message={uploadError} />}
    </section>
  );
}
