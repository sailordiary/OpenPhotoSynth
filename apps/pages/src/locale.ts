import type { Mode } from "@scene";

export type Locale = "en" | "zh";
export type LanguageChoice = "auto" | Locale;

export function storage(key: string, value?: string) {
  try {
    if (value !== undefined) localStorage.setItem(key, value);
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function preferredLocale(): LanguageChoice {
  const value = storage("photosynth.pages-language");
  return value === "en" || value === "zh" ? value : "auto";
}

export function browserLocale(): Locale {
  return (navigator.languages[0] || navigator.language)
    .toLowerCase()
    .startsWith("zh")
    ? "zh"
    : "en";
}

export const captureModes: Mode[] = [
  "classic",
  "panorama",
  "spin",
  "walk",
  "wall",
];
export const modeText: Record<
  Locale,
  Record<Mode, [name: string, description: string]>
> = {
  en: {
    classic: ["Classic", "Explore a place from overlapping angles."],
    panorama: ["Panorama", "Turn the camera from a fixed position."],
    spin: ["Spin", "Circle a subject and keep it in frame."],
    walk: ["Walk", "Follow a path in the order you captured it."],
    wall: ["Wall", "Move parallel to a wall or façade."],
  },
  zh: {
    classic: ["自由探索", "从多个角度拍摄同一场景，并保持画面重叠。"],
    panorama: ["定点全景", "站在固定位置，逐步转动相机。"],
    spin: ["环绕物体", "绕主体移动，始终让主体留在画面内。"],
    walk: ["沿路漫游", "按拍摄顺序沿路线浏览。"],
    wall: ["平行扫拍", "沿墙面或立面平行移动。"],
  },
};

export const copy = {
  en: {
    home: "Studio home",
    examples: "Examples",
    language: "Language",
    automaticLanguage: "Auto",
    enter: "Try the example",
    add: "Import photos",
    zip: "Open ZIP",
    newProject: "New project",
    edit: "Back to project",
    reset: "Back to studio",
    openProject: "Project",
    take: "Example preview",
    previousFrame: "Previous view",
    nextFrame: "Next view",
    chooseFrame: "Choose a view",
    tryAgain: "Try again",
    browser: "Browser studio",
    heroFirst: "Give your photos",
    heroSecond: "a sense of place.",
    heroDescription:
      "Build an interactive scene from overlapping photos, then move through it one viewpoint at a time.",
    onDevice: "Photos stay in this browser",
    requirements: "Browser capabilities",
    whatsIncluded: "JPEG, PNG, WebP, AVIF or BMP",
    supportsZip: "Scene ZIP",
    upload: "JPG, PNG, WebP, AVIF or BMP · up to 48 MB each",
    addMore: "Add photos",
    drop: "Drop photos here",
    dropBody: "Choose overlapping photos to start building your scene.",
    source: "Source photos",
    count: (count: number) => `${count} ${count === 1 ? "photo" : "photos"}`,
    name: "Project name",
    defaultTitle: "Untitled scene",
    reverse: "Reverse order",
    filename: "Sort by name",
    up: "Move earlier",
    down: "Move later",
    remove: "Remove photo",
    move: "Drag to reorder",
    settings: "Scene settings",
    capture: "Capture mode",
    processing: "Processing",
    cpu: "CPU",
    gpu: "GPU",
    auto: "Automatic",
    build: "Build scene",
    rebuild: "Rebuild scene",
    minPhotos: "Add at least three photos to build a scene.",
    enabled: "Available",
    unavailable: "Unavailable",
    checking: "Checking…",
    checkingCapabilities: "Checking browser capabilities…",
    capabilityBody:
      "The browser uses WebAssembly for geometry. Graphics acceleration depends on the browser and device.",
    gpuUnavailable: "WebGPU is unavailable on this browser or device.",
    wasmUnavailable:
      "This browser cannot run the local solver. You can still open a saved scene.",
    webGl: "WebGL 2 viewer",
    webGpu: "WebGPU compute",
    wasm: "WebAssembly",
    close: "Close",
    cancel: "Cancel",
    retry: "Retry",
    dismiss: "Dismiss",
    loading: "Opening scene…",
    importing: "Reading photos…",
    importFailure: (count: number) =>
      `Could not read ${count} ${count === 1 ? "photo" : "photos"}. Choose JPEG, PNG, WebP, AVIF or BMP under 48 MB.`,
    tooMany: (max: number) => `You can import up to ${max} photos.`,
    zipFailure:
      "This ZIP could not be opened. Use an OpenPhotoSynth scene ZIP with a valid scene.json and local assets.",
    exampleFailure: "The example could not be opened. Please try again.",
    failed: "The scene could not be built.",
    canceled: "Build canceled. Your photos and settings are ready to retry.",
    working: "Building your scene",
    idle: "Ready to build",
    running: "In progress",
    complete: "Build complete",
    result: "View scene",
    report: "Quality report",
    engine: "Solver",
    registered: "Registered photos",
    quality: "Synthiness",
    groups: "Connected groups",
    matches: "Matched pairs",
    reprojection: "Median reprojection",
    warnings: "Warnings",
    export: "Export ZIP",
    exporting: "Packing scene ZIP…",
    exportFailure:
      "The ZIP could not be exported. Try again with a smaller project.",
    exported: "ZIP downloaded",
    viewer: "Scene viewer",
    askDiscard: "Leave this project? Export your scene ZIP to keep your work.",
    leaveTitle: "Leave this project?",
    leaveBody:
      "Your unsaved photos and scene changes will be cleared. Export your scene ZIP before leaving to keep it.",
    leave: "Leave project",
    keep: "Keep working",
    returnToViewer: "Return to viewer",
    frame: (current: number, total: number) => `${current} of ${total}`,
    stage: {
      prepare: "Preparing photos",
      features: "Finding features",
      matching: "Matching photos",
      solve: "Estimating cameras",
      geometry: "Building geometry",
      assemble: "Preparing viewer",
    },
  },
  zh: {
    home: "工作室首页",
    examples: "示例",
    language: "语言",
    automaticLanguage: "自动",
    enter: "试用示例",
    add: "导入照片",
    zip: "打开 ZIP",
    newProject: "新建项目",
    edit: "返回项目",
    reset: "返回工作室",
    openProject: "项目",
    take: "示例预览",
    previousFrame: "上一个视角",
    nextFrame: "下一个视角",
    chooseFrame: "选择视角",
    tryAgain: "重试",
    browser: "浏览器工作室",
    heroFirst: "从一组照片，",
    heroSecond: "走进真实场景。",
    heroDescription: "把有重叠的照片合成可交互场景，从一个视角走向下一个。",
    onDevice: "照片留在当前浏览器",
    requirements: "浏览器能力",
    whatsIncluded: "JPEG、PNG、WebP、AVIF 或 BMP",
    supportsZip: "场景 ZIP",
    upload: "JPG、PNG、WebP、AVIF 或 BMP · 每张最大 48 MB",
    addMore: "添加照片",
    drop: "拖放照片到这里",
    dropBody: "选择画面有重叠的照片，开始构建场景。",
    source: "源照片",
    count: (count: number) => `${count} 张照片`,
    name: "项目名称",
    defaultTitle: "未命名场景",
    reverse: "反转顺序",
    filename: "按文件名排序",
    up: "向前移动",
    down: "向后移动",
    remove: "删除照片",
    move: "拖动排序",
    settings: "场景设置",
    capture: "拍摄模式",
    processing: "处理方式",
    cpu: "CPU",
    gpu: "GPU",
    auto: "自动选择",
    build: "构建场景",
    rebuild: "重新构建",
    minPhotos: "至少添加三张照片才能构建场景。",
    enabled: "可用",
    unavailable: "不可用",
    checking: "检查中…",
    checkingCapabilities: "正在检查浏览器能力…",
    capabilityBody:
      "浏览器使用 WebAssembly 进行几何计算。图形加速取决于浏览器和设备。",
    gpuUnavailable: "当前浏览器或设备无法使用 WebGPU。",
    wasmUnavailable: "当前浏览器无法运行本地求解器，仍可打开已保存的场景。",
    webGl: "WebGL 2 查看器",
    webGpu: "WebGPU 计算",
    wasm: "WebAssembly",
    close: "关闭",
    cancel: "取消",
    retry: "重试",
    dismiss: "关闭提示",
    loading: "正在打开场景…",
    importing: "正在读取照片…",
    importFailure: (count: number) =>
      `无法读取 ${count} 张照片。请选择小于 48 MB 的 JPEG、PNG、WebP、AVIF 或 BMP。`,
    tooMany: (max: number) => `最多可导入 ${max} 张照片。`,
    zipFailure:
      "无法打开此 ZIP。请使用包含有效 scene.json 和本地资源的 OpenPhotoSynth 场景 ZIP。",
    exampleFailure: "无法打开示例，请重试。",
    failed: "无法构建场景。",
    canceled: "已取消构建。可以保留当前照片和设置并重试。",
    working: "正在构建场景",
    idle: "可以开始构建",
    running: "进行中",
    complete: "构建完成",
    result: "查看场景",
    report: "质量报告",
    engine: "求解器",
    registered: "已配准照片",
    quality: "合成度",
    groups: "连通组",
    matches: "匹配对",
    reprojection: "重投影误差中位数",
    warnings: "警告",
    export: "导出 ZIP",
    exporting: "正在打包场景 ZIP…",
    exportFailure: "无法导出 ZIP，请用较小的项目重试。",
    exported: "已下载 ZIP",
    viewer: "场景查看器",
    askDiscard: "离开此项目？导出场景 ZIP 可保留结果。",
    leaveTitle: "离开此项目？",
    leaveBody:
      "未保存的照片和场景改动将被清除。离开前可导出场景 ZIP 保留结果。",
    leave: "离开项目",
    keep: "继续编辑",
    returnToViewer: "返回查看器",
    frame: (current: number, total: number) =>
      `第 ${current} 张，共 ${total} 张`,
    stage: {
      prepare: "准备照片",
      features: "提取特征",
      matching: "匹配照片",
      solve: "估计相机位姿",
      geometry: "构建几何",
      assemble: "准备查看器",
    },
  },
};

export type Copy = (typeof copy)[Locale];

export function buildError(error: unknown, locale: Locale) {
  const t = copy[locale];
  if (!(error instanceof Error)) return t.failed;
  if (locale === "en") return `${t.failed} ${error.message}`;
  const message = error.message;
  if (message.startsWith("Matching images lack"))
    return "相机移动产生的视差太小。请从间隔更远的位置拍摄同一场景，原地转动拍摄可选定点全景。";
  if (message.startsWith("No overlapping pair"))
    return "照片不符合定点旋转约束。请保持同一焦距，绕镜头光心转动并增加重叠。";
  if (message.startsWith("No reliable plane"))
    return "无法确定统一平面。请正对同一面墙平行移动，并保留清晰的重叠纹理。";
  if (
    message.startsWith("No image pair") ||
    message.startsWith("Estimated cameras")
  )
    return "未找到足够可靠的对应点。请加入不同视角下有明显共同细节的照片，避开重复纹理。";
  if (message.startsWith("Too few features"))
    return "可用特征太少。请选择清晰且表面纹理丰富的照片。";
  if (message.startsWith("Not enough overlap"))
    return "照片之间的重叠不足。请添加包含共同细节的照片。";
  if (message.startsWith("Unable to register"))
    return "无法配准照片。请检查画面重叠和拍摄时相机的移动方式。";
  if (message === "Unsupported image size.")
    return "照片尺寸超出支持范围。请选择边长至少为 32 像素的照片。";
  if (message.includes("OffscreenCanvas"))
    return "当前浏览器无法在后台处理图像。";
  return t.failed;
}
