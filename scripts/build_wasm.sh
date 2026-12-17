#!/usr/bin/env bash
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cache=${WEB_SFM_CACHE:-"$repo/.cache/web-sfm"}
mkdir -p "$cache"/{downloads,toolchains,build,out}
cache=$(cd -- "$cache" && pwd)

opencv_version=4.12.0
emsdk_version=4.0.10
opencv="$cache/toolchains/opencv-$opencv_version"
emsdk="$cache/toolchains/emsdk-$emsdk_version"
jobs=${WEB_SFM_JOBS:-$(getconf _NPROCESSORS_ONLN)}

fetch_source() {
  local filename=$1 url=$2 sha256=$3
  local archive="$cache/downloads/$filename"
  if ! printf '%s  %s\n' "$sha256" "$archive" | sha256sum --check --status; then
    curl --fail --location --retry 3 --silent --show-error "$url" --output "$archive.tmp"
    printf '%s  %s\n' "$sha256" "$archive.tmp" | sha256sum --check
    mv -- "$archive.tmp" "$archive"
  fi
  tar -xf "$archive" -C "$cache/toolchains"
}

if [[ ! -f "$opencv/CMakeLists.txt" ]]; then
  fetch_source "opencv-$opencv_version.tar.gz" \
    "https://codeload.github.com/opencv/opencv/tar.gz/refs/tags/$opencv_version" \
    44c106d5bb47efec04e531fd93008b3fcd1d27138985c5baf4eafac0e1ec9e9d
fi
if [[ ! -x "$emsdk/emsdk" ]]; then
  fetch_source "emsdk-$emsdk_version.tar.gz" \
    "https://codeload.github.com/emscripten-core/emsdk/tar.gz/refs/tags/$emsdk_version" \
    2497b55ddbba9bf9be2d18cfca3e973d40a0cfaa8d18f6caacb882a65b2faf1c
fi
if [[ ! -x "$emsdk/upstream/emscripten/emcc" ]]; then
  "$emsdk/emsdk" install "$emsdk_version"
fi
if [[ ! -f "$emsdk/.emscripten" ]]; then
  "$emsdk/emsdk" activate --embedded "$emsdk_version"
fi
source "$emsdk/emsdk_env.sh"
export EM_CACHE="$cache/build/emcache"

build_variant() {
  local variant=$1 output=$2
  local build="$cache/build/$variant"
  local flags=()
  local flag_string=""
  # OpenCV 4.12 otherwise assumes SIMD intrinsics are available for every Emscripten target.
  local intrinsics=OFF
  if [[ $variant == simd ]]; then
    flags=(-msimd128)
    flag_string=-msimd128
    intrinsics=ON
  fi
  emcmake cmake -G Ninja -S "$opencv" -B "$build" \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_FLAGS="$flag_string" -DCMAKE_CXX_FLAGS="$flag_string" \
    -DBUILD_LIST=core,imgproc,features2d,calib3d -DBUILD_SHARED_LIBS=OFF -DBUILD_ZLIB=ON \
    -DBUILD_TESTS=OFF -DBUILD_PERF_TESTS=OFF -DBUILD_EXAMPLES=OFF -DBUILD_DOCS=OFF \
    -DBUILD_opencv_apps=OFF -DBUILD_JAVA=OFF -DBUILD_opencv_python2=OFF -DBUILD_opencv_python3=OFF \
    -DCPU_BASELINE= -DCPU_DISPATCH= -DCV_ENABLE_INTRINSICS="$intrinsics" \
    -DWITH_IPP=OFF -DWITH_ITT=OFF -DWITH_OPENCL=OFF \
    -DWITH_PTHREADS_PF=OFF -DWITH_TBB=OFF -DWITH_OPENMP=OFF -DWITH_ADE=OFF \
    -DWITH_EIGEN=OFF -DWITH_LAPACK=OFF -DWITH_PROTOBUF=OFF -DWITH_QUIRC=OFF -DWITH_V4L=OFF \
    -DWITH_JPEG=OFF -DWITH_PNG=OFF -DWITH_TIFF=OFF -DWITH_WEBP=OFF -DWITH_OPENJPEG=OFF \
    -DWITH_OPENEXR=OFF -DWITH_GTK=OFF -DWITH_FFMPEG=OFF -DWITH_GSTREAMER=OFF
  cmake --build "$build" --parallel "$jobs"
  em++ -std=c++17 -O3 -DNDEBUG "${flags[@]}" -fexceptions \
    -I"$build" -I"$opencv/include" -I"$opencv/modules/core/include" \
    -I"$opencv/modules/imgproc/include" -I"$opencv/modules/features2d/include" \
    -I"$opencv/modules/calib3d/include" -I"$opencv/modules/flann/include" \
    "$repo/packages/browser-sfm/native/solver.cpp" \
    -Wl,--start-group "$build"/lib/libopencv_{calib3d,features2d,flann,imgproc,core}.a \
    "$build/3rdparty/lib/libzlib.a" -Wl,--end-group \
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1 \
    -sFILESYSTEM=0 -sMALLOC=emmalloc -sSTACK_SIZE=1048576 -sDISABLE_EXCEPTION_CATCHING=0 \
    -sEXPORTED_FUNCTIONS=_malloc,_free,_sfm_add_image,_sfm_add_pair,_sfm_solve,_sfm_cloud,_sfm_error,_sfm_clear \
    -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPU32,HEAPF32,UTF8ToString \
    -o "$cache/out/$output.js"
}

case ${WEB_SFM_VARIANT:-both} in
  simd) build_variant simd solver ;;
  scalar) build_variant scalar solver-scalar ;;
  both) build_variant simd solver; build_variant scalar solver-scalar ;;
  *) echo 'WEB_SFM_VARIANT must be simd, scalar or both' >&2; exit 2 ;;
esac
cp "$opencv/LICENSE" "$cache/out/OpenCV-LICENSE.txt"
cp "$opencv/3rdparty/zlib/LICENSE" "$cache/out/zlib-LICENSE.txt"
cp "$emsdk/upstream/emscripten/LICENSE" "$cache/out/Emscripten-LICENSE.txt"
