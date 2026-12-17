#include <opencv2/calib3d.hpp>
#include <opencv2/features2d.hpp>
#include <opencv2/imgproc.hpp>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <limits>
#include <map>
#include <numeric>
#include <queue>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

constexpr int featureLimit = 2000;
constexpr int cloudLimit = 50000;
constexpr int minRotationInliers = 10;
constexpr int minTrackInliers = 12;
constexpr int minLinkInliers = 9;
constexpr double minimumParallax = 0.009;
constexpr double minDepth = 1e-5;

using Matrix = cv::Matx33d;
using Vec = cv::Vec3d;
using Color = cv::Vec3b;
using Pixel = cv::Point2d;

struct Feature {
    Pixel px;
    Pixel norm;
    Vec ray;
    Color rgb;
};

struct Frame {
    double focal, cx, cy, initialFocal;
    std::vector<Feature> features;
    Matrix intrinsics() const { return {focal, 0, cx, 0, focal, cy, 0, 0, 1}; }
};

struct Match {
    int a, b;
};

struct Pair {
    int a, b;
    std::vector<Match> matches;
};

enum class Mode { Classic, Panorama, Spin, Walk, Wall };

struct Edge {
    int a, b;
    int fSupport = 0, eSupport = 0, hSupport = 0;
    Matrix rotation = Matrix::eye();
    Vec translation{0, 0, 0};
    Vec plane{0, 0, 0};
    double parallax = 0;
    bool seed = false;
    std::vector<Match> inliers;
};

struct Pose {
    Matrix rotation = Matrix::eye();  // World to camera.
    Vec translation{0, 0, 0};
    int group = -1;
    Vec center() const { return -(rotation.t() * translation); }
};

struct Observation { int frame, feature; };

struct Track {
    std::vector<Observation> views;
    Vec point{0, 0, 0};
    int group = -1;
};

struct Component {
    int group;
    int anchor;
    int baseline;
    Vec plane;
};

std::vector<Frame> frames;
std::vector<Pair> pairs;
std::vector<std::vector<float>> clouds;
std::string output;
std::string error;

Vec unit(Vec value) { return value / cv::norm(value); }

Matrix closestRotation(const Matrix& value) {
    cv::Mat w, u, vt;
    cv::SVD::compute(value, w, u, vt);
    const double sign = cv::determinant(u * vt) < 0 ? -1 : 1;
    Matrix correction(1, 0, 0, 0, 1, 0, 0, 0, sign);
    return Matrix(cv::Mat(u * cv::Mat(correction) * vt));
}

Vec bearing(const Pixel& value) { return unit(Vec(value.x, value.y, 1)); }

Pixel project(const Frame& frame, const Vec& cameraPoint) {
    return {frame.focal * cameraPoint[0] / cameraPoint[2] + frame.cx,
            frame.focal * cameraPoint[1] / cameraPoint[2] + frame.cy};
}

double pixelError(const Frame& frame, const Pose& pose, const Feature& feature, const Vec& point) {
    const Vec cameraPoint = pose.rotation * point + pose.translation;
    if (cameraPoint[2] <= minDepth) return std::numeric_limits<double>::infinity();
    return cv::norm(project(frame, cameraPoint) - feature.px);
}

double rotationError(const Frame& frame, const Vec& ray, const Feature& feature) {
    if (ray[2] <= minDepth) return std::numeric_limits<double>::infinity();
    return cv::norm(project(frame, ray) - feature.px);
}

double quantile(std::vector<double>& values, double fraction) {
    if (values.empty()) return 0;
    const std::size_t position = static_cast<std::size_t>(fraction * (values.size() - 1));
    std::nth_element(values.begin(), values.begin() + position, values.end());
    return values[position];
}

int support(const cv::Mat& mask) { return mask.empty() ? 0 : cv::countNonZero(mask); }

std::vector<Match> selectMatches(const Pair& pair, const cv::Mat& mask) {
    std::vector<Match> result;
    if (mask.empty()) return result;
    for (std::size_t n = 0; n < pair.matches.size(); ++n) {
        if (mask.at<uchar>(static_cast<int>(n))) result.push_back(pair.matches[n]);
    }
    return result;
}

const Feature& view(const Observation& observation) {
    return frames[observation.frame].features[observation.feature];
}

// Triangulate the closest point to two viewing rays, with positive depth in both cameras.
bool intersect(const Pose& a, const Pose& b, const Vec& u, const Vec& v, Vec& point,
               double minAngle = minimumParallax) {
    const Vec dirA = a.rotation.t() * u;
    const Vec dirB = b.rotation.t() * v;
    const Vec centerA = a.center();
    const Vec centerB = b.center();
    const Vec delta = centerB - centerA;
    const double cosine = dirA.dot(dirB);
    const double sineSquared = 1 - cosine * cosine;
    if (sineSquared < minAngle * minAngle) return false;
    const double lengthA = (delta.dot(dirA) - cosine * delta.dot(dirB)) / sineSquared;
    const double lengthB = (cosine * delta.dot(dirA) - delta.dot(dirB)) / sineSquared;
    if (lengthA <= minDepth || lengthB <= minDepth) return false;
    point = 0.5 * (centerA + lengthA * dirA + centerB + lengthB * dirB);
    return true;
}

Matrix rotationFit(const Pair& pair, const std::vector<Match>& samples) {
    Matrix covariance = Matrix::zeros();
    for (const auto& match : samples) {
        const Vec& a = frames[pair.a].features[match.a].ray;
        const Vec& b = frames[pair.b].features[match.b].ray;
        covariance += b * a.t();
    }
    return closestRotation(covariance);
}

std::vector<Match> rotationInliers(const Pair& pair, const Matrix& rotation, double limit) {
    std::vector<Match> inliers;
    for (const auto& match : pair.matches) {
        const auto& a = frames[pair.a].features[match.a];
        const auto& b = frames[pair.b].features[match.b];
        if (rotationError(frames[pair.b], rotation * a.ray, b) < limit &&
            rotationError(frames[pair.a], rotation.t() * b.ray, a) < limit) {
            inliers.push_back(match);
        }
    }
    return inliers;
}

void setFocalScale(double multiplier) {
    for (auto& frame : frames) {
        frame.focal = frame.initialFocal * multiplier;
        for (auto& feature : frame.features) {
            feature.norm = {(feature.px.x - frame.cx) / frame.focal, (feature.px.y - frame.cy) / frame.focal};
            feature.ray = bearing(feature.norm);
        }
    }
}

double panoramaFocalScale() {
    // For a rotating camera, Kb^-1 H Ka is a rotation up to homogeneous scale.
    // The singular values should agree when the focal lengths are correct.
    std::vector<std::pair<double, int>> candidates;
    for (const auto& pair : pairs) {
        if (pair.matches.size() < 28) continue;
        std::vector<Pixel> a, b;
        for (const auto& match : pair.matches) {
            a.push_back(frames[pair.a].features[match.a].norm);
            b.push_back(frames[pair.b].features[match.b].norm);
        }
        cv::Mat mask;
        const double focal = std::min(frames[pair.a].focal, frames[pair.b].focal);
        const auto homography = cv::findHomography(a, b, cv::RANSAC, 3.5 / focal, mask, 600, .995);
        const int inliers = support(mask);
        if (inliers < 24 || inliers * 4 < pair.matches.size() || homography.empty()) continue;
        const double determinant = cv::determinant(homography);
        if (std::abs(determinant) < 1e-8) continue;
        const Matrix normalized = Matrix(homography) / std::cbrt(determinant);
        const double rotationSignal = std::hypot(normalized(2, 0), normalized(2, 1));
        if (rotationSignal < .045) continue;
        const auto orthogonality = [&](double scale) {
            const Matrix change(scale, 0, 0, 0, scale, 0, 0, 0, 1);
            const Matrix calibrated = change.inv() * normalized * change;
            return cv::norm(calibrated * calibrated.t() - Matrix::eye());
        };
        double low = .66, high = 1.6;
        for (int i = 0; i < 22; ++i) {
            const double betweenA = (2 * low + high) / 3;
            const double betweenB = (low + 2 * high) / 3;
            if (orthogonality(betweenA) < orthogonality(betweenB)) high = betweenB;
            else low = betweenA;
        }
        const double factor = .5 * (high + low);
        if (factor < .68 || factor > 1.58 || orthogonality(factor) > .045) continue;
        candidates.emplace_back(factor, std::min(inliers, 280));
    }
    if (candidates.empty()) return 1;
    std::sort(candidates.begin(), candidates.end());
    int total = 0;
    for (const auto& candidate : candidates) total += candidate.second;
    int accumulated = 0;
    double median = 1;
    for (const auto& [scale, count] : candidates) {
        accumulated += count;
        if (2 * accumulated < total) continue;
        median = scale;
        break;
    }
    int votes = 0;
    double weightedScale = 0;
    for (const auto& [scale, count] : candidates) {
        if (std::abs(scale / median - 1) > .10) continue;
        votes += count;
        weightedScale += scale * count;
    }
    return votes * 5 >= total * 3 && votes >= 60 ? weightedScale / votes : 1;
}

void estimateRotation(const Pair& pair, const cv::Mat& homography, Edge& edge) {
    constexpr double threshold = 4.5;
    if (!homography.empty()) {
        Matrix estimate(homography);
        if (cv::determinant(estimate) < 0) estimate *= -1;
        edge.rotation = closestRotation(estimate);
        edge.inliers = rotationInliers(pair, edge.rotation, threshold);
    }
    const int count = static_cast<int>(pair.matches.size());
    cv::RNG rng(0x3adf72b1u + pair.a * 367u + pair.b);
    double probabilityOfFailure = 1;
    for (int trial = 0; trial < 500 && (trial < 30 || probabilityOfFailure > .004); ++trial) {
        const int first = rng.uniform(0, count);
        const int second = rng.uniform(0, count);
        const int third = rng.uniform(0, count);
        if (first == second || first == third || second == third) continue;
        const Matrix rotation = rotationFit(pair, {pair.matches[first], pair.matches[second], pair.matches[third]});
        auto inliers = rotationInliers(pair, rotation, threshold);
        if (inliers.size() > edge.inliers.size()) {
            edge.rotation = rotation;
            edge.inliers = std::move(inliers);
        }
        const double ratio = static_cast<double>(edge.inliers.size()) / count;
        probabilityOfFailure *= 1 - ratio * ratio * ratio;
    }
    if (edge.inliers.size() < minRotationInliers) return;
    for (int i = 0; i < 3; ++i) {
        edge.rotation = rotationFit(pair, edge.inliers);
        edge.inliers = rotationInliers(pair, edge.rotation, threshold);
        if (edge.inliers.size() < minRotationInliers) return;
    }
}

void estimatePlane(const Pair& pair, const cv::Mat& homography, const cv::Mat& mask, Edge& edge) {
    if (edge.hSupport < minTrackInliers || homography.empty()) return;
    edge.inliers = selectMatches(pair, mask);
    std::vector<cv::Mat> rotations, translations, normals;
    cv::decomposeHomographyMat(homography, Matrix::eye(), rotations, translations, normals);
    int best = 0;
    for (std::size_t candidate = 0; candidate < rotations.size(); ++candidate) {
        const Vec normal(normals[candidate]);
        const Pose second{Matrix(rotations[candidate]), Vec(translations[candidate]), 0};
        if (cv::norm(second.translation) < minimumParallax) continue;
        int visible = 0;
        for (const auto& match : edge.inliers) {
            const auto& a = frames[pair.a].features[match.a];
            const auto& b = frames[pair.b].features[match.b];
            const double angle = normal.dot(a.ray);
            if (angle > 0 && pixelError(frames[pair.b], second, b, a.ray / angle) < 6) ++visible;
        }
        if (visible > best) {
            best = visible;
            edge.rotation = second.rotation;
            edge.translation = second.translation;
            edge.plane = normal;
        }
    }
    if (best >= minTrackInliers && best >= 0.85 * edge.inliers.size()) {
        edge.seed = true;
        edge.parallax = cv::norm(edge.translation);
    }
}

Edge estimateEdge(const Pair& pair, Mode mode) {
    Edge edge{};
    edge.a = pair.a;
    edge.b = pair.b;
    if (pair.matches.size() < 8) return edge;
    const Frame& a = frames[pair.a];
    const Frame& b = frames[pair.b];
    std::vector<Pixel> na, nb;
    na.reserve(pair.matches.size());
    nb.reserve(pair.matches.size());
    for (const auto& match : pair.matches) {
        na.push_back(a.features[match.a].norm);
        nb.push_back(b.features[match.b].norm);
    }
    const double focal = std::min(a.focal, b.focal);
    cv::Mat hMask;
    const cv::Mat homography = cv::findHomography(na, nb, cv::RANSAC, 3.5 / focal, hMask, 1000, .995);
    edge.hSupport = support(hMask);
    if (mode == Mode::Panorama) {
        estimateRotation(pair, homography, edge);
        if (edge.inliers.size() < minRotationInliers || edge.inliers.size() * 5 < pair.matches.size()) {
            edge.inliers.clear();
        }
        return edge;
    }
    if (mode == Mode::Wall) {
        estimatePlane(pair, homography, hMask, edge);
        return edge;
    }

    cv::Mat fMask, eMask;
    cv::findFundamentalMat(na, nb, cv::FM_RANSAC, 2.0 / focal, .995, 1200, fMask);
    edge.fSupport = support(fMask);
    if (std::max(edge.fSupport, edge.hSupport) < minLinkInliers) return edge;
    const cv::Mat essential = cv::findEssentialMat(na, nb, Matrix::eye(), cv::RANSAC,
                                                    .995, 2.2 / focal, 1200, eMask);
    edge.eSupport = support(eMask);
    if (essential.rows == 3 && edge.eSupport >= minTrackInliers) {
        cv::Mat r, t, valid = eMask.clone();
        const int facing = cv::recoverPose(essential, na, nb, Matrix::eye(), r, t, 100.0, valid);
        edge.rotation = Matrix(r);
        edge.translation = Vec(t);
        std::vector<double> parallaxes;
        for (const auto& match : selectMatches(pair, valid)) {
            const Vec& u = a.features[match.a].ray;
            const Vec& v = b.features[match.b].ray;
            parallaxes.push_back(cv::norm((edge.rotation * u).cross(v)));
        }
        edge.parallax = quantile(parallaxes, .5);
        const bool mostlyPlanar = edge.hSupport > 0.92 * edge.eSupport;
        edge.seed = facing >= minTrackInliers && facing >= 0.48 * edge.eSupport &&
                    edge.parallax >= minimumParallax * (mostlyPlanar ? 2.5 : 1.0);
        edge.inliers = selectMatches(pair, eMask);
    }
    if (edge.hSupport > 1.2 * edge.inliers.size()) {
        edge.inliers = selectMatches(pair, hMask);
        edge.seed = false;
    } else if (edge.inliers.empty()) {
        edge.inliers = selectMatches(pair, fMask);
    }
    if (edge.inliers.size() * 5 < pair.matches.size()) {
        edge.inliers.clear();
        edge.seed = false;
    }
    return edge;
}

struct Observations {
    std::vector<int> offsets{0};
    std::vector<int> featureTracks;
    std::vector<Track> tracks;
    std::vector<std::vector<int>> imageTracks;

    explicit Observations(const std::vector<Edge>& edges) : imageTracks(frames.size()) {
        std::vector<Observation> featureViews;
        for (int frame = 0; frame < static_cast<int>(frames.size()); ++frame) {
            for (int i = 0; i < static_cast<int>(frames[frame].features.size()); ++i) {
                featureViews.push_back({frame, i});
            }
            offsets.push_back(static_cast<int>(featureViews.size()));
        }
        const std::size_t count = featureViews.size();
        std::vector<int> root(count), sizes(count, 1), next(count, -1), tail(count);
        std::iota(root.begin(), root.end(), 0);
        std::iota(tail.begin(), tail.end(), 0);
        const auto find = [&](int i) {
            while (i != root[i]) {
                root[i] = root[root[i]];
                i = root[i];
            }
            return i;
        };
        std::vector<int> marks(frames.size(), 0);
        int stamp = 0;
        for (const auto& edge : edges) {
            for (const auto& match : edge.inliers) {
                int a = find(offsets[edge.a] + match.a);
                int b = find(offsets[edge.b] + match.b);
                if (a == b) continue;
                if (sizes[a] < sizes[b]) std::swap(a, b);
                ++stamp;
                for (int n = a; n != -1; n = next[n]) marks[featureViews[n].frame] = stamp;
                int n = b;
                while (n != -1 && marks[featureViews[n].frame] != stamp) n = next[n];
                if (n != -1) continue;
                root[b] = a;
                sizes[a] += sizes[b];
                next[tail[a]] = b;
                tail[a] = tail[b];
            }
        }
        featureTracks.assign(count, -1);
        for (int i = 0; i < static_cast<int>(count); ++i) {
            if (root[i] != i || sizes[i] < 2) continue;
            const int index = static_cast<int>(tracks.size());
            Track track;
            track.views.reserve(sizes[i]);
            for (int n = i; n != -1; n = next[n]) {
                const auto observation = featureViews[n];
                featureTracks[n] = index;
                imageTracks[observation.frame].push_back(index);
                track.views.push_back(observation);
            }
            tracks.push_back(std::move(track));
        }
    }
};

std::vector<Observation> registeredViews(const Track& track, const std::vector<Pose>& poses, int group) {
    std::vector<Observation> result;
    for (const auto& observation : track.views) {
        if (poses[observation.frame].group == group) result.push_back(observation);
    }
    return result;
}

bool createPoint(Track& track, const Component& component, const std::vector<Pose>& poses, int newest) {
    auto observations = registeredViews(track, poses, component.group);
    if (observations.size() < 2) return false;
    const auto accept = [&](const Vec& point) {
        int inliers = 0;
        for (const auto& obs : observations) {
            if (pixelError(frames[obs.frame], poses[obs.frame], view(obs), point) < 4.5) ++inliers;
        }
        return inliers >= 2 && inliers * 2 >= static_cast<int>(observations.size());
    };
    Vec point;
    if (component.plane != Vec(0, 0, 0)) {
        for (const auto& obs : observations) {
            const Pose& pose = poses[obs.frame];
            const Vec direction = pose.rotation.t() * view(obs).ray;
            const double denominator = component.plane.dot(direction);
            if (std::abs(denominator) < 0.015) continue;
            const double distance = (1 - component.plane.dot(pose.center())) / denominator;
            if (distance <= minDepth) continue;
            point = pose.center() + distance * direction;
            if (accept(point)) {
                track.point = point;
                track.group = component.group;
                return true;
            }
        }
        return false;
    }
    const auto first = std::find_if(observations.begin(), observations.end(), [&](const Observation& obs) {
        return obs.frame == newest;
    });
    if (first == observations.end()) return false;
    const Pose& a = poses[first->frame];
    const auto& u = view(*first);
    double bestParallax = minimumParallax;
    for (const auto& obs : observations) {
        if (obs.frame == first->frame) continue;
        const Pose& b = poses[obs.frame];
        const auto& v = view(obs);
        const double parallax = cv::norm((a.rotation.t() * u.ray).cross(b.rotation.t() * v.ray));
        if (parallax <= bestParallax) continue;
        if (intersect(a, b, u.ray, v.ray, point) && accept(point)) {
            bestParallax = parallax;
            track.point = point;
        }
    }
    if (bestParallax == minimumParallax) return false;
    track.group = component.group;
    return true;
}

struct Resection {
    std::vector<cv::Point3d> xyz;
    std::vector<Pixel> xy;
};

Resection resectionObservations(int frame, const Observations& structure, int group,
                                const Pose* current = nullptr) {
    Resection resection;
    for (const int trackIndex : structure.imageTracks[frame]) {
        const Track& track = structure.tracks[trackIndex];
        if (track.group != group) continue;
        auto obs = std::find_if(track.views.begin(), track.views.end(), [frame](const Observation& observation) {
            return observation.frame == frame;
        });
        if (current && pixelError(frames[frame], *current, view(*obs), track.point) > 6) continue;
        resection.xyz.emplace_back(track.point);
        resection.xy.push_back(view(*obs).px);
    }
    return resection;
}

bool registerFrame(int frame, const Observations& structure, int group, Pose& pose, int minInliers = minLinkInliers) {
    const auto points = resectionObservations(frame, structure, group);
    if (points.xyz.size() < minInliers) return false;
    const auto calibration = frames[frame].intrinsics();
    cv::Mat r, t, inliers;
    if (!cv::solvePnPRansac(points.xyz, points.xy, calibration, cv::noArray(), r, t,
                            false, 280, 4.5f, .995, inliers, cv::SOLVEPNP_EPNP)) return false;
    if (inliers.rows < minInliers || inliers.rows < .22 * points.xyz.size()) return false;
    if (inliers.rows < minTrackInliers && inliers.rows < .50 * points.xyz.size()) return false;
    Resection good;
    for (int i = 0; i < inliers.rows; ++i) {
        const auto index = inliers.at<int>(i);
        good.xyz.push_back(points.xyz[index]);
        good.xy.push_back(points.xy[index]);
    }
    cv::solvePnPRefineLM(good.xyz, good.xy, calibration, cv::noArray(), r, t);
    Matrix rotation;
    cv::Rodrigues(r, rotation);
    const Vec translation(t);
    if (!cv::checkRange(rotation) || !cv::checkRange(translation)) return false;
    int projected = 0;
    for (std::size_t i = 0; i < good.xyz.size(); ++i) {
        const Vec point = rotation * Vec(good.xyz[i]) + translation;
        if (point[2] > minDepth && cv::norm(project(frames[frame], point) - good.xy[i]) < 5) ++projected;
    }
    if (projected < minInliers || projected < .75 * good.xyz.size()) return false;
    pose = {rotation, translation, group};
    return true;
}

void refinePoint(Track& track, const std::vector<Pose>& poses, const Component& component) {
    Matrix sum = Matrix::zeros();
    Vec rhs(0, 0, 0);
    int used = 0;
    double oldError = 0;
    auto observations = registeredViews(track, poses, track.group);
    for (const auto& obs : observations) {
        const Pose& pose = poses[obs.frame];
        const auto& keypoint = view(obs);
        const double error = pixelError(frames[obs.frame], pose, keypoint, track.point);
        if (error > 6) continue;
        const Vec ray = pose.rotation.t() * keypoint.ray;
        const double depth = (pose.rotation * track.point + pose.translation)[2];
        const double scale = frames[obs.frame].focal / depth;
        const double weight = scale * scale / std::max(1.0, error / 2.5);
        const Matrix perpendicular = weight * (Matrix::eye() - ray * ray.t());
        sum += perpendicular;
        rhs += perpendicular * pose.center();
        oldError += error;
        ++used;
    }
    if (used < 2) return;
    Vec point;
    if (!cv::solve(sum, rhs, point, cv::DECOMP_CHOLESKY)) return;
    if (component.plane != Vec(0, 0, 0)) {
        Vec correction;
        if (!cv::solve(sum, component.plane, correction, cv::DECOMP_CHOLESKY)) return;
        point += correction * ((1 - component.plane.dot(point)) / component.plane.dot(correction));
    }
    double newError = 0;
    for (const auto& obs : observations) {
        if (pixelError(frames[obs.frame], poses[obs.frame], view(obs), track.point) <= 6) {
            newError += pixelError(frames[obs.frame], poses[obs.frame], view(obs), point);
        }
    }
    if (newError < oldError) track.point = point;
}

void refineComponent(std::vector<Pose>& poses, Observations& structure, const Component& component) {
    for (int step = 0; step < 4; ++step) {
        for (auto& track : structure.tracks) {
            if (track.group == component.group) refinePoint(track, poses, component);
        }
        for (int frame = 0; frame < static_cast<int>(frames.size()); ++frame) {
            Pose& pose = poses[frame];
            if (pose.group != component.group || frame == component.anchor || frame == component.baseline) continue;
            const auto usable = resectionObservations(frame, structure, component.group, &pose);
            if (usable.xyz.size() < minTrackInliers) continue;
            Vec rotation, translation = pose.translation;
            cv::Rodrigues(pose.rotation, rotation);
            cv::solvePnPRefineLM(usable.xyz, usable.xy, frames[frame].intrinsics(), cv::noArray(),
                                  rotation, translation, cv::TermCriteria(cv::TermCriteria::COUNT, 8, 0));
            if (cv::checkRange(rotation) && cv::checkRange(translation)) {
                cv::Rodrigues(rotation, pose.rotation);
                pose.translation = translation;
            }
        }
    }
}

std::vector<Component> reconstruct(Mode mode, const std::vector<Edge>& edges,
                                   Observations& structure, std::vector<Pose>& poses) {
    const int minResection = mode == Mode::Wall ? minTrackInliers : minLinkInliers;
    std::vector<Component> components;
    std::vector<int> seeds;
    for (int i = 0; i < static_cast<int>(edges.size()); ++i) {
        if (edges[i].seed) seeds.push_back(i);
    }
    const auto score = [&](const Edge& edge) {
        const double quality = edge.inliers.size() * std::min(1.0, std::sqrt(edge.parallax / .06));
        if (mode == Mode::Classic) return quality;
        const double orderWeight = 1.0 + .18 * std::max(0, edge.b - edge.a - 1);
        return quality / orderWeight;
    };
    std::stable_sort(seeds.begin(), seeds.end(), [&](int a, int b) { return score(edges[a]) > score(edges[b]); });
    for (const int seedIndex : seeds) {
        const Edge& seed = edges[seedIndex];
        if (poses[seed.a].group >= 0 || poses[seed.b].group >= 0) continue;
        const int group = static_cast<int>(components.size());
        const Component component{group, seed.a, seed.b, seed.plane};
        poses[seed.a].group = group;
        poses[seed.b] = {seed.rotation, seed.translation, group};

        std::vector<int> available(frames.size(), 0), failedAt(frames.size(), 0);
        std::vector<int> initialized;
        const auto triangulate = [&](int frame) {
            for (const auto index : structure.imageTracks[frame]) {
                Track& track = structure.tracks[index];
                if (track.group >= 0 || !createPoint(track, component, poses, frame)) continue;
                initialized.push_back(index);
                for (const auto& obs : track.views) ++available[obs.frame];
            }
        };
        triangulate(seed.b);
        if (initialized.size() < minTrackInliers) {
            for (const auto index : initialized) structure.tracks[index].group = -1;
            poses[seed.a] = poses[seed.b] = Pose{};
            continue;
        }
        const auto extend = [&]() {
            while (true) {
                int best = -1;
                int bestScore = 0;
                for (int frame = 0; frame < static_cast<int>(frames.size()); ++frame) {
                    const int score = available[frame];
                    if (poses[frame].group < 0 && score >= minResection && score > failedAt[frame] && score > bestScore) {
                        best = frame;
                        bestScore = score;
                    }
                }
                if (best < 0) break;
                if (registerFrame(best, structure, group, poses[best], minResection)) triangulate(best);
                else failedAt[best] = bestScore + std::max(3, bestScore / 8);
            }
        };
        extend();
        refineComponent(poses, structure, component);
        std::fill(failedAt.begin(), failedAt.end(), 0);
        const auto before = initialized.size();
        extend();
        if (initialized.size() > before) refineComponent(poses, structure, component);
        components.push_back(component);
    }
    return components;
}

struct Similarity {
    Matrix rotation;
    double scale;
    Vec shift;

    Vec forward(const Vec& point) const { return scale * (rotation * point) + shift; }
    Vec inverse(const Vec& point) const { return rotation.t() * (point - shift) / scale; }
};

struct SharedPoint { Vec source, target; const Track* track; };

bool fitSimilarity(const std::vector<SharedPoint>& points, const std::vector<int>& indices, Similarity& fit) {
    Vec sourceMean(0, 0, 0), targetMean(0, 0, 0);
    for (const auto index : indices) {
        sourceMean += points[index].source;
        targetMean += points[index].target;
    }
    sourceMean *= 1.0 / indices.size();
    targetMean *= 1.0 / indices.size();
    double variance = 0;
    Matrix covariance = Matrix::zeros();
    for (const auto index : indices) {
        const Vec source = points[index].source - sourceMean;
        const Vec target = points[index].target - targetMean;
        covariance += target * source.t();
        variance += source.dot(source);
    }
    if (variance < 1e-8) return false;
    fit.rotation = closestRotation(covariance);
    const Matrix aligned = fit.rotation.t() * covariance;
    fit.scale = (aligned(0, 0) + aligned(1, 1) + aligned(2, 2)) / variance;
    if (fit.scale < .015 || fit.scale > 65) return false;
    fit.shift = targetMean - fit.scale * (fit.rotation * sourceMean);
    return cv::checkRange(fit.shift);
}

bool alignComponents(const std::vector<SharedPoint>& points, const std::vector<Pose>& poses,
                     int source, int target, Similarity& fit) {
    if (points.size() < 12) return false;
    const auto inliers = [&](const Similarity& transform) {
        std::vector<int> accepted;
        for (int i = 0; i < static_cast<int>(points.size()); ++i) {
            const SharedPoint& pair = points[i];
            const Vec sourcePoint = transform.inverse(pair.target);
            const Vec targetPoint = transform.forward(pair.source);
            int sourceViews = 0, targetViews = 0;
            for (const auto& obs : pair.track->views) {
                const Pose& pose = poses[obs.frame];
                if (pose.group == source && pixelError(frames[obs.frame], pose, view(obs), sourcePoint) < 5) ++sourceViews;
                if (pose.group == target && pixelError(frames[obs.frame], pose, view(obs), targetPoint) < 5) ++targetViews;
            }
            if (sourceViews >= 2 && targetViews >= 2) accepted.push_back(i);
        }
        return accepted;
    };
    cv::RNG rng(0x513249cdu + source * 37u + target);
    std::vector<int> best;
    const int count = static_cast<int>(points.size());
    for (int trial = 0; trial < 260 && (trial < 35 || best.size() < .78 * points.size()); ++trial) {
        const int a = rng.uniform(0, count), b = rng.uniform(0, count), c = rng.uniform(0, count);
        if (a == b || a == c || b == c) continue;
        Similarity candidate;
        if (!fitSimilarity(points, {a, b, c}, candidate)) continue;
        auto verified = inliers(candidate);
        if (verified.size() > best.size()) {
            fit = candidate;
            best = std::move(verified);
        }
    }
    if (best.size() < 12 || best.size() * 3 < points.size()) return false;
    Similarity refined;
    if (fitSimilarity(points, best, refined) && inliers(refined).size() >= best.size()) fit = refined;
    return true;
}

void mergeComponents(std::vector<Component>& components, Observations& structure, std::vector<Pose>& poses) {
    bool merged = true;
    while (merged && components.size() > 1) {
        merged = false;
        std::map<std::pair<int, int>, std::vector<SharedPoint>> overlap;
        for (const auto& track : structure.tracks) {
            if (track.views.size() < 4) continue;
            std::map<int, int> groups;
            for (const auto& obs : track.views) {
                if (poses[obs.frame].group >= 0) ++groups[poses[obs.frame].group];
            }
            if (groups.size() < 2) continue;
            std::vector<std::pair<int, Vec>> reconstructed;
            for (const auto& [group, count] : groups) {
                if (count < 2) continue;
                if (track.group == group) {
                    reconstructed.emplace_back(group, track.point);
                    continue;
                }
                const auto component = std::find_if(components.begin(), components.end(), [id = group](const Component& item) {
                    return item.group == id;
                });
                Track local{registeredViews(track, poses, group)};
                for (const auto& obs : local.views) {
                    if (!createPoint(local, *component, poses, obs.frame)) continue;
                    reconstructed.emplace_back(group, local.point);
                    break;
                }
            }
            for (std::size_t a = 0; a < reconstructed.size(); ++a) {
                for (std::size_t b = a + 1; b < reconstructed.size(); ++b) {
                    const auto& [target, x] = reconstructed[a];
                    const auto& [source, y] = reconstructed[b];
                    auto& shared = overlap[{target, source}];
                    if (shared.size() < 1200) shared.push_back({y, x, &track});
                }
            }
        }
        for (const auto& [groups, points] : overlap) {
            const int target = groups.first;
            const int source = groups.second;
            Similarity transform;
            if (!alignComponents(points, poses, source, target, transform)) continue;
            for (auto& pose : poses) {
                if (pose.group != source) continue;
                const Vec center = transform.forward(pose.center());
                pose.rotation = pose.rotation * transform.rotation.t();
                pose.translation = -(pose.rotation * center);
                pose.group = target;
            }
            for (auto& track : structure.tracks) {
                if (track.group != source) continue;
                track.point = transform.forward(track.point);
                track.group = target;
            }
            components.erase(std::remove_if(components.begin(), components.end(), [source](const Component& component) {
                return component.group == source;
            }), components.end());
            const auto component = std::find_if(components.begin(), components.end(), [&](const Component& item) {
                return item.group == target;
            });
            for (int frame = 0; frame < static_cast<int>(frames.size()); ++frame) {
                if (poses[frame].group >= 0 || !registerFrame(frame, structure, target, poses[frame])) continue;
                for (const int index : structure.imageTracks[frame]) {
                    if (structure.tracks[index].group < 0) createPoint(structure.tracks[index], *component, poses, frame);
                }
            }
            refineComponent(poses, structure, *component);
            merged = true;
            break;
        }
    }
    for (int group = 0; group < static_cast<int>(components.size()); ++group) {
        const int previous = components[group].group;
        if (previous == group) continue;
        components[group].group = group;
        for (auto& pose : poses) if (pose.group == previous) pose.group = group;
        for (auto& track : structure.tracks) if (track.group == previous) track.group = group;
    }
}

struct Adjacent { int frame, edge; };

std::vector<std::vector<Adjacent>> edgeGraph(const std::vector<Edge>& edges) {
    std::vector<std::vector<Adjacent>> graph(frames.size());
    for (int i = 0; i < static_cast<int>(edges.size()); ++i) {
        const Edge& edge = edges[i];
        graph[edge.a].push_back({edge.b, i});
        graph[edge.b].push_back({edge.a, i});
    }
    return graph;
}

double rotationAngle(const Matrix& first, const Matrix& second) {
    const Matrix relative = first * second.t();
    return std::acos(std::clamp((relative(0, 0) + relative(1, 1) + relative(2, 2) - 1) / 2, -1.0, 1.0));
}

void reconstructPanorama(const std::vector<Edge>& edges, std::vector<Pose>& poses) {
    const auto graph = edgeGraph(edges);
    std::vector<int> anchors;
    for (const Edge& initial : edges) {
        if (poses[initial.a].group >= 0 || poses[initial.b].group >= 0) continue;
        const int group = static_cast<int>(anchors.size());
        anchors.push_back(initial.a);
        poses[initial.a].group = group;
        using Candidate = std::array<int, 3>;
        std::priority_queue<Candidate> candidates;
        const auto enqueue = [&](int source) {
            for (const auto& link : graph[source]) {
                if (poses[link.frame].group < 0) {
                    candidates.push({static_cast<int>(edges[link.edge].inliers.size()), source, link.edge});
                }
            }
        };
        enqueue(initial.a);
        while (!candidates.empty()) {
            const auto candidate = candidates.top();
            candidates.pop();
            const int source = candidate[1];
            const Edge& edge = edges[candidate[2]];
            const bool forwards = edge.a == source;
            const int target = forwards ? edge.b : edge.a;
            if (poses[target].group >= 0) continue;
            poses[target].group = group;
            poses[target].rotation = (forwards ? edge.rotation : edge.rotation.t()) * poses[source].rotation;
            enqueue(target);
        }
    }
    // Close rotation cycles while holding one gauge camera fixed per connected component.
    for (int iteration = 0; iteration < 36; ++iteration) {
        double largestChange = 0;
        for (int frame = 0; frame < static_cast<int>(poses.size()); ++frame) {
            Pose& current = poses[frame];
            if (current.group < 0 || frame == anchors[current.group]) continue;
            Matrix target = Matrix::zeros();
            double weightSum = 0;
            for (const auto& link : graph[frame]) {
                const Edge& edge = edges[link.edge];
                const auto& neighbor = poses[link.frame];
                const Matrix expected = (edge.b == frame ? edge.rotation : edge.rotation.t()) * neighbor.rotation;
                const double angle = rotationAngle(expected, current.rotation);
                const double weight = std::sqrt(edge.inliers.size()) / (1 + (angle * 45) * (angle * 45));
                target += weight * expected;
                weightSum += weight;
            }
            if (weightSum > 0) {
                const Matrix updated = closestRotation(target + weightSum * .2 * current.rotation);
                largestChange = std::max(largestChange, rotationAngle(updated, current.rotation));
                current.rotation = updated;
            }
        }
        if (largestChange < 1e-6) break;
    }
}

struct VerifiedEdge { int a, b, support; };

std::vector<VerifiedEdge> verifyEdges(const std::vector<Edge>& edges, const Observations* structure,
                                      const std::vector<Pose>& poses, std::vector<double>& panoramaErrors) {
    std::vector<VerifiedEdge> links;
    for (const auto& edge : edges) {
        const Pose& a = poses[edge.a];
        const Pose& b = poses[edge.b];
        if (a.group < 0 || a.group != b.group) continue;
        const auto& frameA = frames[edge.a];
        const auto& frameB = frames[edge.b];
        const Matrix relative = b.rotation * a.rotation.t();
        std::vector<double> residuals;
        for (const auto& match : edge.inliers) {
            const auto& u = frameA.features[match.a];
            const auto& v = frameB.features[match.b];
            double errA, errB;
            if (!structure) {
                errA = rotationError(frameA, relative.t() * v.ray, u);
                errB = rotationError(frameB, relative * u.ray, v);
            } else {
                const int trackA = structure->featureTracks[structure->offsets[edge.a] + match.a];
                const int trackB = structure->featureTracks[structure->offsets[edge.b] + match.b];
                const auto track = trackA >= 0 && trackA == trackB ? &structure->tracks[trackA] : nullptr;
                Vec point;
                if (track && track->group == a.group) {
                    point = track->point;
                } else if (!intersect(a, b, u.ray, v.ray, point, .001)) {
                    if (cv::norm(a.center() - b.center()) > .01) continue;
                    const double ea = rotationError(frameA, relative.t() * v.ray, u);
                    const double eb = rotationError(frameB, relative * u.ray, v);
                    if (std::max(ea, eb) < 6) residuals.push_back(.5 * (ea + eb));
                    continue;
                }
                errA = pixelError(frameA, a, u, point);
                errB = pixelError(frameB, b, v, point);
            }
            if (std::max(errA, errB) < 6) residuals.push_back(.5 * (errA + errB));
        }
        if (residuals.size() < 8 || residuals.size() < .40 * edge.inliers.size()) continue;
        links.push_back({edge.a, edge.b, static_cast<int>(residuals.size())});
        if (!structure) panoramaErrors.insert(panoramaErrors.end(), residuals.begin(), residuals.end());
    }
    std::stable_sort(links.begin(), links.end(), [](const VerifiedEdge& a, const VerifiedEdge& b) {
        return a.support > b.support;
    });
    return links;
}

std::vector<std::vector<int>> neighbors(const std::vector<VerifiedEdge>& links, Mode mode) {
    std::vector<std::vector<int>> result(frames.size());
    for (const auto& link : links) {
        const bool neighboring = mode != Mode::Classic && link.b - link.a <= 2;
        if (neighboring || (result[link.a].size() < 10 && result[link.b].size() < 10)) {
            result[link.a].push_back(link.b);
            result[link.b].push_back(link.a);
        }
    }
    return result;
}

std::vector<int> principalPath(const std::vector<Pose>& poses,
                               const std::vector<std::vector<int>>& graph, Mode mode) {
    std::vector<int> sizes(frames.size(), 0);
    for (const auto& pose : poses) {
        if (pose.group >= 0) ++sizes[pose.group];
    }
    const auto mainGroup = std::distance(sizes.begin(), std::max_element(sizes.begin(), sizes.end()));
    std::vector<int> path;
    for (int frame = 0; frame < static_cast<int>(frames.size()); ++frame) {
        if (poses[frame].group == mainGroup) path.push_back(frame);
    }
    if (mode != Mode::Classic || path.size() < 3) return path;
    // Closest connected unvisited camera, maintaining continuity where the graph permits it.
    std::vector<int> remaining(path.begin() + 1, path.end());
    path.resize(1);
    while (!remaining.empty()) {
        const int current = path.back();
        const auto score = [&](int candidate) {
            const auto& links = graph[current];
            const bool connected = std::find(links.begin(), links.end(), candidate) != links.end();
            return std::pair(!connected, cv::norm(poses[candidate].center() - poses[current].center()));
        };
        const auto next = std::min_element(remaining.begin(), remaining.end(), [&](int a, int b) {
            return score(a) < score(b);
        });
        path.push_back(*next);
        remaining.erase(next);
    }
    return path;
}

bool hasLoop(const std::vector<int>& path, const std::vector<Pose>& poses,
             const std::vector<VerifiedEdge>& links, Mode mode) {
    if (path.size() < 4 || mode == Mode::Classic || mode == Mode::Wall) return false;
    const int a = path.front();
    const int b = path.back();
    if (std::none_of(links.begin(), links.end(), [=](const VerifiedEdge& edge) { return edge.a == a && edge.b == b; })) {
        return false;
    }
    const bool panorama = mode == Mode::Panorama;
    const auto distance = [&](int first, int second) {
        if (panorama) return rotationAngle(poses[first].rotation, poses[second].rotation);
        return cv::norm(poses[first].center() - poses[second].center());
    };
    double traveled = 0;
    double furthest = 0;
    for (std::size_t i = 1; i < path.size(); ++i) {
        traveled += distance(path[i - 1], path[i]);
        furthest = std::max(furthest, distance(a, path[i]));
    }
    const double closure = distance(a, b);
    if (panorama) return traveled + closure > 4.5 && closure < 1.2;
    return furthest > minDepth && closure < .45 * furthest && traveled > 1.6 * furthest;
}

void collectClouds(const Observations& structure, const std::vector<Pose>& poses, int groups,
                   std::vector<double>& residuals) {
    clouds.assign(groups, {});
    for (const auto& track : structure.tracks) {
        if (track.group < 0) continue;
        Vec rgb(0, 0, 0);
        std::vector<double> errors;
        int good = 0;
        auto& cloud = clouds[track.group];
        for (const auto& obs : track.views) {
            const auto& pose = poses[obs.frame];
            if (pose.group != track.group) continue;
            const auto& feature = view(obs);
            const double reprojection = pixelError(frames[obs.frame], pose, feature, track.point);
            if (reprojection <= 6) {
                errors.push_back(reprojection);
                rgb += Vec(feature.rgb);
                ++good;
            }
        }
        if (good < 2) continue;
        residuals.insert(residuals.end(), errors.begin(), errors.end());
        if (cloud.size() / 6 >= cloudLimit) continue;
        for (const double value : track.point.val) cloud.push_back(static_cast<float>(value));
        for (const double value : rgb.val) cloud.push_back(static_cast<float>(value / (255 * good)));
    }
}

void printIntegers(std::ostringstream& out, const std::vector<int>& values) {
    out << '[';
    for (std::size_t i = 0; i < values.size(); ++i) {
        if (i) out << ',';
        out << values[i];
    }
    out << ']';
}

void printCamera(std::ostringstream& out, const Frame& frame, const Pose& pose, const std::vector<int>& links,
                 const std::vector<Vec>& planes) {
    const Matrix rotation = pose.rotation.t();
    const Vec center = pose.center();
    out << "{\"c2w\":[";
    for (int row = 0; row < 3; ++row) {
        for (int col = 0; col < 3; ++col) out << rotation(row, col) << ',';
        out << center[row] << ',';
    }
    out << "0,0,0,1],\"k\":[" << frame.focal << ',' << frame.focal << ',' << frame.cx << ',' << frame.cy
        << "],\"group\":" << pose.group << ",\"neighbors\":";
    printIntegers(out, links);
    if (!planes.empty()) {
        const Vec plane = planes[pose.group];
        const double cosine = plane.dot(rotation * Vec(0, 0, 1));
        if (std::abs(cosine) > .015) {
            const double distance = (1 - plane.dot(center)) / cosine;
            if (distance > minDepth && std::isfinite(distance)) out << ",\"planeDepth\":" << distance;
        }
    }
    out << '}';
}

std::string run(Mode mode) {
    if (frames.size() < 2) throw std::runtime_error("At least two photos are needed to estimate geometry.");
    clouds.clear();
    cv::setNumThreads(1);
    cv::setRNGSeed(25049);
    setFocalScale(1);
    if (mode == Mode::Panorama) setFocalScale(panoramaFocalScale());
    int lowTexture = 0;
    for (const auto& frame : frames) {
        if (frame.features.size() < minTrackInliers) ++lowTexture;
    }
    int fEdges = 0, eEdges = 0, hEdges = 0;
    std::vector<Edge> edges;
    edges.reserve(pairs.size());
    for (const auto& pair : pairs) {
        auto edge = estimateEdge(pair, mode);
        if (edge.fSupport >= minTrackInliers) ++fEdges;
        if (edge.eSupport >= minTrackInliers) ++eEdges;
        if (edge.hSupport >= minTrackInliers) ++hEdges;
        int minInliers = minLinkInliers;
        if (mode == Mode::Panorama) minInliers = minRotationInliers;
        if (mode == Mode::Wall) minInliers = minTrackInliers;
        if (edge.inliers.size() >= minInliers) {
            edges.push_back(std::move(edge));
        }
    }
    std::stable_sort(edges.begin(), edges.end(), [](const Edge& a, const Edge& b) {
        return a.inliers.size() > b.inliers.size();
    });
    if (edges.empty()) {
        if (mode == Mode::Panorama) {
            throw std::runtime_error("No overlapping pair supports a shared camera center. Check photo overlap, focal length and rotation about one position.");
        }
        throw std::runtime_error("No image pair has enough geometrically consistent feature matches. Try photos with more overlap and distinct detail.");
    }
    std::vector<Pose> poses(frames.size());
    std::vector<double> errors;
    std::vector<VerifiedEdge> links;
    std::vector<Vec> planes;
    int groups = 0;
    if (mode == Mode::Panorama) {
        reconstructPanorama(edges, poses);
        links = verifyEdges(edges, nullptr, poses, errors);
        for (const auto& pose : poses) groups = std::max(groups, pose.group + 1);
    } else {
        Observations structure(edges);
        auto components = reconstruct(mode, edges, structure, poses);
        if (mode != Mode::Wall) mergeComponents(components, structure, poses);
        groups = static_cast<int>(components.size());
        if (!groups) {
            if (mode == Mode::Wall) {
                throw std::runtime_error("No reliable plane pose could be recovered. Include textured overlapping views from different positions facing the same plane.");
            }
            throw std::runtime_error("Matching images lack a reliable triangulation baseline. Try overlapping views taken from more separated camera positions.");
        }
        links = verifyEdges(edges, &structure, poses, errors);
        collectClouds(structure, poses, groups, errors);
        if (mode == Mode::Wall) {
            for (const auto& component : components) planes.push_back(component.plane);
        }
    }
    if (errors.empty() || links.empty()) {
        throw std::runtime_error("Estimated cameras did not pass reprojection checks. Check photo overlap and camera calibration.");
    }
    const auto graph = neighbors(links, mode);
    const auto path = principalPath(poses, graph, mode);
    std::ostringstream out;
    out << std::setprecision(10) << "{\"cameras\":[";
    for (std::size_t frame = 0; frame < frames.size(); ++frame) {
        if (frame) out << ',';
        if (poses[frame].group < 0) out << "null";
        else printCamera(out, frames[frame], poses[frame], graph[frame], planes);
    }
    out << "],\"clouds\":[";
    bool first = true;
    for (int group = 0; group < static_cast<int>(clouds.size()); ++group) {
        if (clouds[group].empty()) continue;
        if (!first) out << ',';
        first = false;
        out << "{\"group\":" << group << ",\"floatCount\":" << clouds[group].size() << '}';
    }
    out << "],\"path\":";
    printIntegers(out, path);
    out << ",\"loop\":" << (hasLoop(path, poses, links, mode) ? "true" : "false")
        << ",\"medianPx\":" << quantile(errors, .5) << ",\"p90Px\":" << quantile(errors, .9)
        << ",\"quality\":{\"inputPairs\":" << pairs.size() << ",\"verifiedPairs\":" << links.size()
        << ",\"fundamentalPairs\":" << fEdges << ",\"essentialPairs\":" << eEdges
        << ",\"homographyPairs\":" << hEdges << ",\"lowTexturePhotos\":" << lowTexture
        << ",\"components\":" << groups << ",\"residualCount\":" << errors.size() << "}}";
    return out.str();
}

}  // namespace

extern "C" {

int sfm_add_image(const std::uint8_t* rgba, int width, int height, double focal, std::uint8_t* descriptors) {
    try {
        if (!rgba || !descriptors || width <= 0 || height <= 0 || !std::isfinite(focal) || focal < 1) {
            throw std::invalid_argument("Invalid image size, pixel data or focal length.");
        }
        cv::Mat input(height, width, CV_8UC4, const_cast<std::uint8_t*>(rgba));
        cv::Mat gray, descriptorMatrix;
        cv::cvtColor(input, gray, cv::COLOR_RGBA2GRAY);
        std::vector<cv::KeyPoint> keypoints;
        const auto orb = cv::ORB::create(featureLimit);
        orb->detectAndCompute(gray, cv::noArray(), keypoints, descriptorMatrix);
        const int count = std::min(featureLimit, static_cast<int>(keypoints.size()));
        Frame frame{focal, (width - 1) * .5, (height - 1) * .5, focal, {}};
        frame.features.reserve(count);
        for (int i = 0; i < count; ++i) {
            const Pixel pixel = keypoints[i].pt;
            const Pixel normalized{(pixel.x - frame.cx) / focal, (pixel.y - frame.cy) / focal};
            const auto color = input.at<cv::Vec4b>(cvRound(pixel.y), cvRound(pixel.x));
            frame.features.push_back({pixel, normalized, bearing(normalized), Color(color[0], color[1], color[2])});
            std::copy_n(descriptorMatrix.ptr<std::uint8_t>(i), 32, descriptors + i * 32);
        }
        frames.push_back(std::move(frame));
        return count;
    } catch (const std::exception& failure) {
        error = failure.what();
        return -1;
    }
}

int sfm_add_pair(int first, int second, const std::uint32_t* indices, int matches) {
    try {
        if (first < 0 || second < 0 || first == second ||
            std::max(first, second) >= static_cast<int>(frames.size()) || matches < 0 || (!indices && matches)) {
            throw std::invalid_argument("Invalid image pair.");
        }
        Pair pair{std::min(first, second), std::max(first, second), {}};
        pair.matches.reserve(matches);
        for (int i = 0; i < matches; ++i) {
            const auto a = indices[i * 2];
            const auto b = indices[i * 2 + 1];
            if (a >= frames[first].features.size() || b >= frames[second].features.size()) {
                throw std::invalid_argument("A match refers to a missing ORB keypoint.");
            }
            if (first < second) pair.matches.push_back({static_cast<int>(a), static_cast<int>(b)});
            else pair.matches.push_back({static_cast<int>(b), static_cast<int>(a)});
        }
        if (!pair.matches.empty()) pairs.push_back(std::move(pair));
        return 0;
    } catch (const std::exception& failure) {
        error = failure.what();
        return -1;
    }
}

const char* sfm_solve(int mode) {
    try {
        if (mode < 0 || mode > static_cast<int>(Mode::Wall)) throw std::invalid_argument("Unknown solver mode.");
        output = run(static_cast<Mode>(mode));
        return output.c_str();
    } catch (const std::exception& failure) {
        error = failure.what();
        return nullptr;
    }
}

const float* sfm_cloud(int group) {
    if (group < 0 || group >= static_cast<int>(clouds.size())) return nullptr;
    return clouds[group].data();
}

const char* sfm_error() { return error.c_str(); }

void sfm_clear() {
    frames = {};
    pairs = {};
    clouds = {};
    output = {};
    error = {};
}

}  // extern "C"
