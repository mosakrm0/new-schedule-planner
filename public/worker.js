importScripts('./schedule-core.js?v=7');

self.onmessage = function (e) {
    const { requestId, coursesSections, options } = e.data || {};
    try {
        const result = self.ScheduleCore.solveSchedules(coursesSections, options);
        self.postMessage({ requestId, result });
    } catch (err) {
        self.postMessage({
            requestId,
            error: (err && err.message) ? err.message : 'Worker execution failed'
        });
    }
};
