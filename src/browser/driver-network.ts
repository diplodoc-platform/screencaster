import type {BrowserContext} from 'playwright';

export interface NetworkOrigins {
    allowedOrigins?: string[];
    blockedOrigins?: string[];
    allowsNavigation: (url: string) => boolean;
}

export async function installOriginRules(context: BrowserContext, rules: NetworkOrigins) {
    const {allowedOrigins, blockedOrigins} = rules;
    const restrictResources = Boolean(allowedOrigins || blockedOrigins?.length);
    const permitted = (url: string, navigation = false) => {
        const parsed = new URL(url);
        return (
            (!navigation || rules.allowsNavigation(url)) &&
            !parsed.username &&
            !parsed.password &&
            (!allowedOrigins || allowedOrigins.includes(parsed.origin)) &&
            !blockedOrigins?.includes(parsed.origin)
        );
    };
    await context.route('**/*', async (route) => {
        try {
            const request = route.request();
            const navigation = request.isNavigationRequest() && !request.frame().parentFrame();
            if (!navigation && !restrictResources) return await route.fallback();
            const url = request.url();
            if (!permitted(url, navigation)) return await route.abort('blockedbyclient');
            // Playwright routes may skip subsequent redirect hops. Fetch just
            // this hop and check the destination before allowing navigation.
            const response = await route.fetch({maxRedirects: 0, maxRetries: 0});
            const redirect = response.headers().location;
            if (
                redirect &&
                response.status() >= 300 &&
                response.status() < 400 &&
                !permitted(new URL(redirect, url).href, navigation)
            )
                return await route.abort('blockedbyclient');
            await route.fulfill({response});
        } catch {
            await route.abort('failed').catch(() => {});
        }
    });
    if (!restrictResources) return;
    await context.routeWebSocket('**/*', async (socket) => {
        try {
            if (permitted(socket.url())) socket.connectToServer();
            else await socket.close();
        } catch {
            await socket.close().catch(() => {});
        }
    });
}
