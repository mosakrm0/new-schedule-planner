const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const workerPath = path.join(__dirname, '..', 'public', 'worker.js');
const scheduleCorePath = path.join(__dirname, '..', 'public', 'schedule-core.js');
const workerSrc = fs.readFileSync(workerPath, 'utf8');
const scheduleCoreSrc = fs.readFileSync(scheduleCorePath, 'utf8');

function createWorkerSandbox({ failImportScripts = false } = {}) {
    const posted = [];
    const importedUrls = [];
    const selfObj = {
        postMessage(msg) {
            posted.push(msg && typeof msg === 'object' ? Object.assign({}, msg) : msg);
        }
    };
    const context = {
        self: selfObj,
        importScripts(url) {
            importedUrls.push(url);
            if (failImportScripts) {
                throw new Error('Failed to fetch schedule-core.js');
            }
            vm.runInContext(scheduleCoreSrc, context, { filename: 'schedule-core.js' });
        }
    };
    vm.createContext(context);
    vm.runInContext(workerSrc, context, { filename: 'worker.js' });
    return { self: selfObj, posted, importedUrls };
}

test('worker.js loads schedule-core.js?v=11, solves schedules, and echoes requestId', () => {
    const { self, posted, importedUrls } = createWorkerSandbox();
    assert.deepEqual(importedUrls, ['./schedule-core.js?v=11']);
    assert.equal(posted.length, 0);

    const coursesSections = [
        [{ 'اسم المادة': 'A', 'رقم المادة': 'A1', 'ش.': '1', 'الاوقات': 'ح 08:00 09:00', 'القاعات': '101', 'الحالة': 'متاحة', 'ملاحظات': '' }],
        [{ 'اسم المادة': 'B', 'رقم المادة': 'B1', 'ش.': '1', 'الاوقات': 'ح 09:00 10:00', 'القاعات': '102', 'الحالة': 'متاحة', 'ملاحظات': '' }]
    ];

    self.onmessage({
        data: {
            requestId: 42,
            coursesSections,
            options: { sortMode: 'balanced' }
        }
    });

    assert.equal(posted.length, 1);
    assert.equal(posted[0].requestId, 42);
    assert.equal(posted[0].error, undefined);
    assert.equal(posted[0].result.totalFound, 1);
    assert.equal(posted[0].result.validSchedules.length, 1);
});

test('worker.js reports importScripts initialization failures and rejects subsequent messages with requestId', () => {
    const { self, posted, importedUrls } = createWorkerSandbox({ failImportScripts: true });
    assert.deepEqual(importedUrls, ['./schedule-core.js?v=11']);
    assert.equal(posted.length, 1);
    assert.deepEqual(posted[0], {
        requestId: null,
        error: 'Failed to fetch schedule-core.js'
    });

    self.onmessage({
        data: {
            requestId: 7,
            coursesSections: [],
            options: {}
        }
    });

    assert.equal(posted.length, 2);
    assert.deepEqual(posted[1], {
        requestId: 7,
        error: 'Failed to fetch schedule-core.js'
    });
});

test('worker.js catches runtime solve errors, echoes requestId, and resets currentRequestId', () => {
    const { self, posted } = createWorkerSandbox();
    self.ScheduleCore.solveSchedules = () => {
        throw new Error('Synthetic solver crash');
    };

    self.onmessage({
        data: {
            requestId: 99,
            coursesSections: [[]],
            options: {}
        }
    });

    assert.equal(posted.length, 1);
    assert.deepEqual(posted[0], {
        requestId: 99,
        error: 'Synthetic solver crash'
    });

    // Verify finally block cleared currentRequestId before any later global error
    self.onerror('Late error');
    assert.equal(posted.length, 2);
    assert.deepEqual(posted[1], {
        requestId: null,
        error: 'Late error'
    });
});

test('R2-032: worker.js normalizes omitted requestId to null on both success and error responses', () => {
    const { self, posted } = createWorkerSandbox();

    self.onmessage({
        data: {
            coursesSections: [],
            options: {}
        }
    });
    assert.equal(posted.length, 1);
    assert.equal(posted[0].requestId, null);
    assert.equal(posted[0].error, undefined);

    self.ScheduleCore.solveSchedules = () => {
        throw new Error('Boom');
    };
    self.onmessage({
        data: {
            coursesSections: [[]],
            options: {}
        }
    });
    assert.equal(posted.length, 2);
    assert.deepEqual(posted[1], {
        requestId: null,
        error: 'Boom'
    });
});
