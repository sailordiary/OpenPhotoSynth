import type { Mode } from "@scene";

export interface ModeInfo {
  id: Mode;
  name: string;
  english: string;
  summary: string;
  guide: string;
  tips: [string, string];
}

export const modes: ModeInfo[] = [
  {
    id: "classic",
    name: "自由探索",
    english: "Classic",
    summary: "从多个角度拍摄同一个空间。",
    guide:
      "围绕场景寻找不同视角，每次只移动一小段，让相邻照片保留共同的参照物。",
    tips: [
      "先拍场景全貌，再靠近补充细节。",
      "用有纹理、光线稳定的区域连接不同视角。",
    ],
  },
  {
    id: "panorama",
    name: "定点全景",
    english: "Panorama",
    summary: "站在一个位置，转动相机。",
    guide:
      "保持相机在同一位置，沿水平方向逐步转动。需要覆盖上下方时，再补拍一圈。",
    tips: ["让前后照片有约一半画面重叠。", "围绕镜头转动，避免跨步移动。"],
  },
  {
    id: "spin",
    name: "环绕物体",
    english: "Spin",
    summary: "绕着主体拍摄一整圈。",
    guide: "让物体始终靠近画面中心，沿圆弧小步移动，尽量保持与主体的距离一致。",
    tips: [
      "对每一步使用相近的焦距与取景。",
      "拍完一圈后，可从另一个高度补拍。",
    ],
  },
  {
    id: "walk",
    name: "沿路漫游",
    english: "Walk",
    summary: "沿着连续路线记录前进视角。",
    guide:
      "面向行进方向拍摄，按顺序小步前进。拐弯处减小拍摄间隔，保留前后画面的连续性。",
    tips: [
      "尽量保持相机高度和方向稳定。",
      "从视频导入时，使用清晰且缓慢移动的片段。",
    ],
  },
  {
    id: "wall",
    name: "平行扫拍",
    english: "Wall",
    summary: "沿墙面或长立面平行移动。",
    guide:
      "镜头朝向墙面，沿墙平行移动，保持相机到墙面的距离。过高或过宽的立面可分行拍摄。",
    tips: [
      "避免只靠转动相机覆盖整面墙。",
      "让相邻行和相邻照片都保留足够重叠。",
    ],
  },
];

export const modeInfo = (mode: Mode) =>
  modes.find((info) => info.id === mode) ?? modes[0];

function Camera({
  x,
  y,
  rotation = 0,
}: {
  x: number;
  y: number;
  rotation?: number;
}) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rotation})`}>
      <path d="M-5-3h10v7H-5z" fill="currentColor" fillOpacity=".15" />
      <path d="M-5-3h10v7H-5z M-2-3l-2-4h8L2-3" />
    </g>
  );
}

export function CaptureDiagram({
  mode,
  className,
}: {
  mode: Mode;
  className?: string;
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 200 110"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <g opacity=".24">
        <path
          d="M18 98H182M18 80H182M18 62H182M18 44H182M18 26H182M28 13v89m18-89v89m18-89v89m18-89v89m18-89v89m18-89v89m18-89v89m18-89v89m18-89v89"
          strokeWidth=".6"
        />
      </g>
      {mode === "classic" && (
        <>
          <path
            opacity=".48"
            strokeDasharray="3 5"
            d="M32 79L59 30l35 47 39-44 34 40M59 30l74 3M32 79l62-2 73-4"
          />
          <path
            opacity=".65"
            d="M81 49l19-11 19 11v21l-19 11-19-11zM81 49l19 11 19-11m-19 11v21"
          />
          <Camera x={33} y={79} rotation={63} />
          <Camera x={59} y={30} rotation={130} />
          <Camera x={94} y={91} rotation={16} />
          <Camera x={133} y={33} rotation={229} />
          <Camera x={168} y={73} rotation={-62} />
        </>
      )}
      {mode === "panorama" && (
        <>
          <path
            opacity=".48"
            strokeDasharray="3 5"
            d="M40 70a62 62 0 0 1 120 0M100 78l-55-27m55 27-26-51m26 51V21m0 57 26-51m-26 51 55-27"
          />
          <path d="M37 60a66 66 0 0 1 124-3m-6-5 7 8 4-8" />
          <path opacity=".58" d="M87 77a13 13 0 1 0 26 0 13 13 0 0 0-26 0Z" />
          <Camera x={100} y={77} />
        </>
      )}
      {mode === "spin" && (
        <>
          <ellipse
            cx="100"
            cy="58"
            rx="66"
            ry="35"
            opacity=".6"
            strokeDasharray="4 5"
          />
          <path d="M108 93a66 35 0 0 0 53-23m-7 2 8-4 2 8" />
          <path
            d="M82 49l18-10 18 10v21l-18 10-18-10zM82 49l18 10 18-10m-18 10v21"
            fill="currentColor"
            fillOpacity=".09"
          />
          <Camera x={34} y={58} rotation={90} />
          <Camera x={67} y={28} rotation={145} />
          <Camera x={133} y={28} rotation={-145} />
          <Camera x={167} y={58} rotation={-90} />
          <Camera x={100} y={93} />
        </>
      )}
      {mode === "walk" && (
        <>
          <path
            opacity=".48"
            d="M23 83c25 4 47-2 67-20 25-22 40-31 82-29M23 99c32 4 57-3 79-23 25-22 35-28 70-25"
          />
          <path
            strokeDasharray="3 4"
            d="M23 91c38 4 57-5 73-21 22-21 38-30 77-28"
          />
          <path d="m167 37 7 5-7 5" />
          <Camera x={43} y={91} rotation={87} />
          <Camera x={73} y={84} rotation={70} />
          <Camera x={100} y={67} rotation={48} />
          <Camera x={129} y={49} rotation={64} />
          <Camera x={154} y={42} rotation={90} />
        </>
      )}
      {mode === "wall" && (
        <>
          <path
            opacity=".65"
            d="M26 27h148v31H26zM26 37h148m-148 11h148M45 27v10m24-10v10m24-10v10m24-10v10m24-10v10m24-10v10M33 37v11m24-11v11m24-11v11m24-11v11m24-11v11m24-11v11M45 48v10m24-10v10m24-10v10m24-10v10m24-10v10m24-10v10"
          />
          <path d="M28 85h145m-7-5 7 5-7 5" strokeDasharray="3 4" />
          <path opacity=".5" d="M44 72v-8m28 8v-8m28 8v-8m28 8v-8m28 8v-8" />
          <Camera x={44} y={84} />
          <Camera x={72} y={84} />
          <Camera x={100} y={84} />
          <Camera x={128} y={84} />
          <Camera x={156} y={84} />
        </>
      )}
    </svg>
  );
}
