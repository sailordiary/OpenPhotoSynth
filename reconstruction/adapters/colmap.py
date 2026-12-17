"""Incremental geometric registration using the verified SIFT match graph."""

from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

from reconstruction.geometry.features import atomic_npz


def solve(subset, edges, features, cache, progress, key=None):
    archive = cache / f"colmap-v1-{key}.npz" if key else None
    if archive is not None and archive.is_file():
        try:
            with np.load(archive) as saved:
                camera_table, poses, intrinsics = (
                    saved[name] for name in ("camera_table", "poses", "intrinsics")
                )
                point_table, xyz = (saved[name] for name in ("point_table", "xyz"))
                observation_table = saved["observation_table"]
                result = [({}, []) for _ in range(int(camera_table[-1, 0]) + 1)]
                for (model, image), pose, k in zip(camera_table, poses, intrinsics):
                    result[model][0][int(image)] = dict(c2w=pose, k=k)
                for (model, start, stop), point in zip(point_table, xyz):
                    track = {
                        int(image): int(feature) for image, feature in observation_table[start:stop]
                    }
                    result[model][1].append((point, track))
                progress(1)
                return result
        except OSError, ValueError, KeyError, EOFError, IndexError:
            pass
    result = _solve(subset, edges, features, cache, progress)
    if archive is not None and result:
        camera_table, poses, intrinsics = [], [], []
        point_table, xyz, observation_table = [], [], []
        for model, (cameras, points) in enumerate(result):
            for image, camera in cameras.items():
                camera_table.append((model, image))
                poses.append(camera["c2w"])
                intrinsics.append(camera["k"])
            for point, track in points:
                start = len(observation_table)
                observation_table.extend(track.items())
                point_table.append((model, start, len(observation_table)))
                xyz.append(point)
        atomic_npz(
            archive,
            camera_table=camera_table,
            poses=poses,
            intrinsics=intrinsics,
            point_table=point_table,
            xyz=xyz,
            observation_table=observation_table,
        )
    return result


def _solve(subset, edges, features, cache, progress):
    import pycolmap as colmap

    options = colmap.IncrementalPipelineOptions()
    options.num_threads = 6
    options.random_seed = 0
    options.min_model_size = 2
    options.min_num_matches = 22
    options.max_num_models = min(8, len(subset) // 2)
    options.extract_colors = False
    options.mapper.init_min_num_inliers = 30
    options.mapper.init_min_tri_angle = 2
    options.mapper.abs_pose_min_num_inliers = 16
    options.mapper.abs_pose_max_error = 7.0
    options.mapper.filter_max_reproj_error = 4.0
    options.mapper.filter_min_tri_angle = 0.65
    options.triangulation.ignore_two_view_tracks = False
    options.triangulation.min_angle = 0.65
    options.min_focal_length_ratio = 0.28
    options.max_focal_length_ratio = 4
    options.ba_refine_extra_params = False
    options.ba_global_max_num_iterations = 30
    options.ba_local_max_num_iterations = 20
    options.ba_global_frames_ratio = 1.25
    registered_count = 0

    def registered():
        nonlocal registered_count
        registered_count += 1
        progress(min(0.97, 0.25 + 0.72 * registered_count / len(subset)))

    with TemporaryDirectory(dir=cache) as temporary:
        base = Path(temporary)
        db_path = base / "matches.db"
        db = colmap.Database.open(db_path)
        old_log_level = colmap.logging.minloglevel
        colmap.logging.minloglevel = colmap.logging.Level.WARNING
        try:
            for idx in subset:
                f = features[idx]
                image_id = idx + 1
                camera = colmap.Camera.create_from_model_name(
                    image_id, "PINHOLE", f.k[0], f.width, f.height
                )
                camera.params = f.k + [0, 0, 0.5, 0.5]
                camera.has_prior_focal_length = True
                db.write_camera(camera, use_camera_id=True)
                rig = colmap.Rig(rig_id=image_id)
                rig.add_ref_sensor(camera.sensor_id)
                db.write_rig(rig, use_rig_id=True)
                image = colmap.Image(image_id=image_id, name=f"{idx:07}.jpg", camera_id=image_id)
                image.frame_id = image_id
                frame = colmap.Frame(frame_id=image_id, rig_id=image_id)
                frame.add_data_id(image.data_id)
                db.write_frame(frame, use_frame_id=True)
                db.write_image(image, use_image_id=True)
                db.write_keypoints(image_id, f.points + 0.5)
            for k, edge in enumerate(edges):
                pair = colmap.TwoViewGeometry()
                pair.inlier_matches = edge.matches.astype(np.uint32)
                pair.config = int(
                    colmap.TwoViewGeometryConfiguration.CALIBRATED
                    if edge.planar.mean() < 0.9
                    else colmap.TwoViewGeometryConfiguration.PLANAR_OR_PANORAMIC
                )
                db.write_two_view_geometry(edge.a + 1, edge.b + 1, pair)
                progress(0.24 * (k + 1) / len(edges))
            db.close()
            db = None
            output = base / "output"
            output.mkdir()
            reconstructions = colmap.incremental_mapping(
                db_path, base, output, options, next_image_callback=registered
            )
        finally:
            if db is not None:
                db.close()
            colmap.logging.minloglevel = old_log_level
    result = []
    for scene in sorted(reconstructions.values(), key=lambda model: -model.num_reg_images()):
        cameras = {}
        for img in scene.images.values():
            if img.has_pose:
                pose = np.eye(4)
                pose[:3] = img.cam_from_world().inverse().matrix()
                cameras[img.image_id - 1] = dict(
                    c2w=pose, k=np.asarray(img.camera.params) - [0, 0, 0.5, 0.5]
                )
        points = []
        for point in scene.points3D.values():
            observed = {item.image_id - 1: item.point2D_idx for item in point.track.elements}
            if all(i in cameras for i in observed) and len(observed) >= 2:
                points.append((np.asarray(point.xyz), observed))
        if len(cameras) >= 2 and points:
            result.append((cameras, points))
    return result
