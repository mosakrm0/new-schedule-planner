import { showToast } from './utils.js';

export async function exportSchedule(cardElement, rank, btnElement) {
    if (typeof html2canvas === 'undefined') {
        showToast('تعذّر تحميل مكتبة التصدير — يرجى التحقق من اتصال الإنترنت وإعادة تحميل الصفحة.', 4000);
        return;
    }

    const isMobile = window.innerWidth <= 760;

    try {
        btnElement.textContent = 'جاري التصدير...';
        btnElement.disabled = true;
        cardElement.dataset.exportTarget = '1';

        const canvas = await html2canvas(cardElement, {
            scale: window.devicePixelRatio > 1 ? 2 : 1.5,
            useCORS: true,
            backgroundColor: '#fffcec',
            windowWidth: isMobile ? 1024 : document.documentElement.offsetWidth,
            width: isMobile ? 1024 : undefined,
            onclone(clonedDoc) {
                const clonedCard = clonedDoc.querySelector('[data-export-target="1"]');
                if (!clonedCard) return;
                clonedCard.classList.add('open');
                const clonedScroll = clonedCard.querySelector('.calendar-scroll-wrap');
                if (clonedScroll) clonedScroll.style.overflowX = 'visible';
                if (isMobile) {
                    clonedCard.style.width = '1024px';
                    clonedCard.style.maxWidth = '1024px';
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
        delete cardElement.dataset.exportTarget;
        btnElement.textContent = 'تصدير';
        btnElement.disabled = false;
    }
}
