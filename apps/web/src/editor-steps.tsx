import { Check } from "lucide-react";

export function EditorSteps({ active }: { active: 1 | 2 }) {
  return (
    <ol className="editor-steps" aria-label="创建步骤">
      <li
        className={active === 1 ? "current" : "completed"}
        aria-current={active === 1 ? "step" : undefined}
      >
        <i>{active === 1 ? "1" : <Check size={15} />}</i>项目信息
      </li>
      <li
        className={active === 2 ? "current" : ""}
        aria-current={active === 2 ? "step" : undefined}
      >
        <i>2</i>素材与重建
      </li>
    </ol>
  );
}
