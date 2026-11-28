importScripts('./schedule-core.js?v=6');

self.onmessage = function (e) {
    const { requestId, coursesSections, options } = e.data || {};
    const result = self.ScheduleCore.solveSchedules(coursesSections, options);
    self.postMessage({ requestId, result });
};
