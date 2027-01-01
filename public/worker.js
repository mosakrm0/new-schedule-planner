let currentRequestId = null;
let initError = null;

self.onerror = function (message) {
    self.postMessage({
        requestId: currentRequestId,
        error: typeof message === 'string' ? message : 'Worker script error'
    });
    return true;
};

self.onunhandledrejection = function (e) {
    const reason = e && e.reason;
    self.postMessage({
        requestId: currentRequestId,
        error: (reason && reason.message) ? reason.message : 'Worker unhandled rejection'
    });
};

try {
    importScripts('./schedule-core.js?v=11');
} catch (err) {
    initError = (err && err.message) ? err.message : 'Failed to load schedule-core.js';
    self.postMessage({ requestId: null, error: initError });
}

self.onmessage = function (e) {
    const { requestId, coursesSections, options } = e.data || {};
    currentRequestId = requestId ?? null;
    try {
        if (initError || !self.ScheduleCore) {
            throw new Error(initError || 'ScheduleCore failed to initialize');
        }
        const result = self.ScheduleCore.solveSchedules(coursesSections, options);
        self.postMessage({ requestId: currentRequestId, result });
    } catch (err) {
        self.postMessage({
            requestId: currentRequestId,
            error: (err && err.message) ? err.message : 'Worker execution failed'
        });
    } finally {
        currentRequestId = null;
    }
};
