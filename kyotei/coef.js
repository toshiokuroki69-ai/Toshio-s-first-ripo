// Made by tools/fit_model.js from 13568 races (2026-09-01〜2026-11-30). Do not edit by hand.
// One row per finishing place (1着, 2着, 3着); columns: wr, wr1, st, st1, motor, motor1, tenji, tenji1, course, course1, setsu, setsu1, venue_1, venue_2, venue_456, wind_1, wind_2, wind_456, lane2, lane3, lane4, lane5, lane6
(function (root) {
  const COEF = [
    [0.3991, -0.1614, -0.7801, 0.3541, 0.1141, -0.0126, -0.4532, 0.1493, 0.2108, 0.8846, -0.1811, 0.0056, 0.3777, 0.0364, -0.0291, -0.1817, -0.1943, 0.0204, -1.4076, -1.5851, -1.8347, -2.2944, -3.0201],
    [0.434, -0.2067, -0.1055, -0.3285, 0.0814, -0.0081, -0.2362, 0.1601, 0.0487, 0.1258, -0.2018, 0.087, 0.0794, -0.0162, -0.1607, 0.0536, 0.1054, 0.0874, -0.5474, -0.6119, -0.9445, -1.2356, -1.8527],
    [0.403, -0.1625, -0.1714, 0.0383, 0.0551, -0.0994, -0.1957, 0.0698, -0.0005, -0.0314, -0.1887, 0.2006, 0.0217, -0.062, -0.131, -0.0337, 0.0704, 0.066, -0.1496, -0.0869, -0.1939, -0.4136, -0.6768],
  ];
  if (typeof module !== "undefined" && module.exports) module.exports = COEF;
  else root.KyoteiCoef = COEF;
})(typeof window !== "undefined" ? window : globalThis);
