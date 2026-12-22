// Made by tools/fit_model.js from 13568 races (2026-09-01〜2026-11-30). Do not edit by hand.
// One row per finishing place (1着, 2着, 3着); columns: wr, wr1, st, st1, motor, motor1, tenji, tenji1, course, course1, venue_1, venue_2, venue_456, wind_1, wind_2, wind_456, lane2, lane3, lane4, lane5, lane6
(function (root) {
  const COEF = [
    [0.4493, -0.1688, -0.8141, 0.3556, 0.1224, -0.0157, -0.479, 0.1512, 0.2099, 0.8958, 0.3819, 0.0432, -0.0265, -0.1827, -0.189, 0.0204, -1.3995, -1.5779, -1.8224, -2.2796, -2.9837],
    [0.4878, -0.2312, -0.1439, -0.3227, 0.0905, -0.0156, -0.2629, 0.1764, 0.0493, 0.1327, 0.08, -0.0124, -0.1588, 0.0493, 0.1077, 0.0871, -0.5372, -0.6038, -0.9309, -1.2222, -1.8157],
    [0.4544, -0.2158, -0.2082, 0.0753, 0.064, -0.1115, -0.219, 0.0925, -0.0006, -0.0348, 0.0226, -0.0538, -0.1281, -0.0336, 0.0766, 0.0637, -0.1496, -0.0871, -0.1934, -0.4133, -0.6596],
  ];
  if (typeof module !== "undefined" && module.exports) module.exports = COEF;
  else root.KyoteiCoef = COEF;
})(typeof window !== "undefined" ? window : globalThis);
