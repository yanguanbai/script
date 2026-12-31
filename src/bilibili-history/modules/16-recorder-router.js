    const Router = (() => {
        const subscribers = new Set();
        let installed = false;
        let pollTimer = null;
        const currentRoute = () => {
            const url = new URL(location.href);
            return `${url.origin}${url.pathname}${url.search}`;
        };
        let lastUrl = currentRoute();
        const notify = () => {
            const url = currentRoute();
            if (url === lastUrl) return;
            const previousUrl = lastUrl;
            lastUrl = url;
            for (const subscriber of [...subscribers]) {
                if (!subscribers.has(subscriber)) continue;
                try { subscriber(url, previousUrl); }
                catch (error) { console.error(`${TAG} [路由调度]`, error); }
            }
        };
        const install = () => {
            if (installed) return;
            installed = true;
            lastUrl = currentRoute();
            for (const method of ['pushState', 'replaceState']) {
                const original = history[method];
                history[method] = function (...args) {
                    const result = Reflect.apply(original, this, args);
                    notify();
                    return result;
                };
            }
            window.addEventListener('popstate', notify);
            window.addEventListener('hashchange', notify);
        };
        return {
            subscribe(subscriber) {
                install();
                subscribers.add(subscriber);
                if (pollTimer === null) pollTimer = setInterval(notify, Math.max(250, Number(CONFIG.RECORD_INTERVAL) || 5000));
                return () => {
                    subscribers.delete(subscriber);
                    if (!subscribers.size && pollTimer !== null) {
                        clearInterval(pollTimer);
                        pollTimer = null;
                    }
                };
            },
            currentRoute
        };
    })();

    const PageRecorderController = (() => {
        let started = false;
        let unsubscribe = null;
        let cleanupRecorder = null;
        let startTimer = null;
        const stopRecorder = (reason = 'switch') => {
            if (startTimer !== null) clearTimeout(startTimer);
            startTimer = null;
            const cleanup = cleanupRecorder;
            cleanupRecorder = null;
            if (cleanup) cleanup(reason);
        };
        const activate = ({ skipInitialCycle = false } = {}) => {
            const url = new URL(location.href);
            try { PlaybackUI.render(); }
            catch (error) { console.error(`${TAG} [播放悬浮窗] 创建失败：`, error); }
            if (url.hostname === 'live.bilibili.com') {
                cleanupRecorder = startLiveRecorder();
            } else if (url.hostname === 'www.bilibili.com'
                && /^\/(?:video\/|bangumi\/play\/)/.test(url.pathname)) {
                cleanupRecorder = startPlaybackRecorder({ skipInitialCycle });
            }
        };
        const onRoute = () => {
            stopRecorder('switch');
            // 让站点先完成本轮路由更新；连续跳转只启动最后一个页面。
            startTimer = setTimeout(() => {
                startTimer = null;
                activate({ skipInitialCycle: true });
            }, 300);
        };
        const suspend = () => {
            stopRecorder('exit');
            if (unsubscribe) unsubscribe();
            unsubscribe = null;
        };
        const resume = () => {
            if (unsubscribe) return;
            unsubscribe = Router.subscribe(onRoute);
            activate();
        };
        return {
            start() {
                if (started) return;
                started = true;
                window.addEventListener('pagehide', suspend);
                window.addEventListener('pageshow', resume);
                resume();
            },
            stop() {
                suspend();
                window.removeEventListener('pagehide', suspend);
                window.removeEventListener('pageshow', resume);
                started = false;
            }
        };
    })();

