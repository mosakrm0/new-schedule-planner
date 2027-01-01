import { showToast } from './utils.js';

export async function exportSchedule(cardElement, rank, btnElement) {
    if (typeof html2canvas === 'undefined') {
        showToast('تعذّر تحميل مكتبة التصدير — يرجى التحقق من اتصال الإنترنت وإعادة تحميل الصفحة.', 4000);
        return;
    }

    const isMobile = window.innerWidth <= 760;
    const calPanel = cardElement.querySelector('.calendar-panel');
    const isCalendarVisible = Boolean(calPanel && calPanel.style.display !== 'none');
    const calGrid = isCalendarVisible ? calPanel.querySelector('.calendar-grid') : null;
    const calExceedsCard = Boolean(calGrid && calGrid.scrollWidth > cardElement.clientWidth);
    const needsWideExport = isMobile || calExceedsCard;
    const exportWidth = needsWideExport
        ? Math.max(1024, calGrid ? calGrid.scrollWidth + 60 : 1024)
        : document.documentElement.offsetWidth;
    const exportId = `exp-${rank}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    try {
        btnElement.textContent = 'جاري التصدير...';
        btnElement.disabled = true;
        cardElement.dataset.exportTarget = exportId;

        const canvas = await html2canvas(cardElement, {
            scale: window.devicePixelRatio > 1 ? 2 : 1.5,
            useCORS: true,
            backgroundColor: '#fffcec',
            windowWidth: exportWidth,
            width: needsWideExport ? exportWidth : undefined,
            onclone(clonedDoc) {
                const clonedCard = clonedDoc.querySelector(`[data-export-target="${exportId}"]`);
                if (!clonedCard) return;
                clonedCard.classList.add('open');
                const clonedScroll = clonedCard.querySelector('.calendar-scroll-wrap');
                if (clonedScroll) clonedScroll.style.overflowX = 'visible';
                if (needsWideExport) {
                    clonedCard.style.width = `${exportWidth}px`;
                    clonedCard.style.maxWidth = `${exportWidth}px`;
                }
            }
        });

        await new Promise((resolve, reject) => {
            if (typeof canvas.toBlob === 'function') {
                canvas.toBlob(blob => {
                    if (!blob) {
                        reject(new Error('Failed to generate PNG blob'));
                        return;
                    }
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `schedule_${rank}.png`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    resolve();
                }, 'image/png');
            } else {
                const a = document.createElement('a');
                a.href = canvas.toDataURL('image/png');
                a.download = `schedule_${rank}.png`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                resolve();
            }
        });

        showToast(`تم تصدير الجدول رقم ${rank} كصورة بنجاح`);
    } catch (err) {
        console.error('Error exporting image:', err);
        showToast('حدث خطأ أثناء تصدير الصورة');
    } finally {
        if (cardElement.dataset.exportTarget === exportId) {
            delete cardElement.dataset.exportTarget;
        }
        btnElement.textContent = 'تصدير';
        btnElement.disabled = false;
    }
}
