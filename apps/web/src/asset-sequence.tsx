import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  ChevronDown,
  Film,
  GripVertical,
  Images,
  Plus,
  Scissors,
  X,
} from "lucide-react";
import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { Asset } from "./api";
import { isVideo } from "./media-files";

interface AssetSequenceProps {
  assets: Asset[];
  order: string[];
  setOrder: Dispatch<SetStateAction<string[]>>;
  locked: boolean;
}

export function AssetSequence({
  assets,
  order,
  setOrder,
  locked,
}: AssetSequenceProps) {
  const [target, setTarget] = useState<string>();
  const [trim, setTrim] = useState<{ first: number; last: number }>();
  const dragged = useRef<string | null>(null);
  const ordered = new Set(order);
  const fromId = new Map(assets.map((asset) => [asset.id, asset]));
  const excluded = assets.filter((asset) => !ordered.has(asset.id));
  function reorder(id: string, index: number) {
    setTrim(undefined);
    setOrder((current) => {
      const items = current.filter((item) => item !== id);
      items.splice(index, 0, id);
      return items;
    });
  }

  return (
    <section
      className="editor-panel sequence-section"
      aria-labelledby="sequence-heading"
    >
      <div className="section-heading">
        <div>
          <h2 id="sequence-heading">照片顺序</h2>
          <p>
            {order.length} 张参与重建
            {excluded.length > 0 && ` · ${excluded.length} 张已排除`}
          </p>
        </div>
        <div className="sequence-actions">
          <button
            type="button"
            className="btn btn-secondary btn-small"
            disabled={locked || order.length < 2}
            onClick={() => {
              setOrder((items) => [...items].reverse());
              setTrim(undefined);
            }}
          >
            <ArrowDownUp size={15} /> 反转
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-small"
            aria-expanded={Boolean(trim)}
            disabled={locked || order.length < 2}
            onClick={() =>
              setTrim((current) =>
                current ? undefined : { first: 1, last: order.length },
              )
            }
          >
            <Scissors size={15} /> 裁剪
          </button>
        </div>
      </div>
      {trim && (
        <form
          className="trim-form"
          onSubmit={(event) => {
            event.preventDefault();
            setOrder((items) => items.slice(trim.first - 1, trim.last));
            setTrim(undefined);
          }}
        >
          <label>
            起始位置
            <input
              className="text-field"
              type="number"
              min={1}
              max={Math.max(1, trim.last - 1)}
              required
              value={trim.first || ""}
              onChange={(event) =>
                setTrim({ ...trim, first: Number(event.target.value) })
              }
            />
          </label>
          <label>
            结束位置
            <input
              className="text-field"
              type="number"
              min={trim.first + 1}
              max={order.length}
              required
              value={trim.last || ""}
              onChange={(event) =>
                setTrim({ ...trim, last: Number(event.target.value) })
              }
            />
          </label>
          <button
            type="submit"
            className="btn btn-primary btn-small"
            disabled={locked}
          >
            保留区间
          </button>
        </form>
      )}
      {order.length ? (
        <ol className="asset-list">
          {order.map((id, index) => {
            const asset = fromId.get(id);
            if (!asset) return null;
            return (
              <li
                key={id}
                className={`asset-row${target === id ? " asset-target" : ""}`}
                draggable={!locked}
                onDragStart={(event) => {
                  dragged.current = id;
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", id);
                }}
                onDragOver={(event) => {
                  if (dragged.current && dragged.current !== id) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setTarget(id);
                  }
                }}
                onDragLeave={(event) => {
                  if (
                    !event.currentTarget.contains(
                      event.relatedTarget as Node | null,
                    )
                  )
                    setTarget((current) =>
                      current === id ? undefined : current,
                    );
                }}
                onDrop={(event) => {
                  if (dragged.current) {
                    event.preventDefault();
                    reorder(dragged.current, index);
                  }
                  dragged.current = null;
                  setTarget(undefined);
                }}
                onDragEnd={() => {
                  dragged.current = null;
                  setTarget(undefined);
                }}
              >
                <GripVertical className="drag-grip" size={16} />
                <span className="asset-index">{index + 1}</span>
                <PhotoInfo asset={asset} />
                <div className="asset-actions">
                  <button
                    className="icon-btn"
                    type="button"
                    title="上移"
                    aria-label={`上移 ${asset.name}`}
                    disabled={locked || index === 0}
                    onClick={() => reorder(id, index - 1)}
                  >
                    <ArrowUp size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    type="button"
                    title="下移"
                    aria-label={`下移 ${asset.name}`}
                    disabled={locked || index === order.length - 1}
                    onClick={() => reorder(id, index + 1)}
                  >
                    <ArrowDown size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    type="button"
                    title="排除照片"
                    aria-label={`排除 ${asset.name}`}
                    disabled={locked}
                    onClick={() => {
                      setOrder((items) => items.filter((item) => item !== id));
                      setTrim(undefined);
                    }}
                  >
                    <X size={17} />
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="empty-sequence">
          <Images size={24} />
          <p>添加至少两张有重叠的照片。</p>
        </div>
      )}
      {excluded.length > 0 && (
        <details className="excluded-assets">
          <summary>
            已排除的照片<span>{excluded.length}</span>
            <ChevronDown size={16} />
          </summary>
          <ul className="asset-list">
            {excluded.map((asset) => (
              <li key={asset.id} className="asset-row excluded-row">
                <PhotoInfo asset={asset} />
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  disabled={locked}
                  onClick={() => setOrder((items) => [...items, asset.id])}
                >
                  <Plus size={15} /> 使用
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function PhotoInfo({ asset }: { asset: Asset }) {
  return (
    <>
      <img
        className="asset-thumb"
        src={asset.thumb}
        alt=""
        loading="lazy"
        draggable={false}
      />
      <div className="asset-name">
        <strong title={asset.name}>
          {isVideo(asset.name.split(" · ")[0]) && <Film size={14} />}{" "}
          {asset.name}
        </strong>
        <span>
          {asset.width} × {asset.height}
        </span>
      </div>
    </>
  );
}
