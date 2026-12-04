package org.plainhand.app;

import java.net.URI;
import java.util.regex.Pattern;

final class HostedSignIn {
    private static final String HOST = "plainhand-cloud.vercel.app";
    private static final String CALLBACK = "https://" + HOST + "/auth/callback";
    private static final Pattern CODE = Pattern.compile("code=[A-Za-z0-9_-]{1,512}");

    private HostedSignIn() {}

    static String callback(String target, String server) {
        if (target == null || server == null) return null;
        try {
            URI from = URI.create(server);
            URI link = URI.create(target);
            if (!officialHost(from) || !officialHost(link) || !"/auth/callback".equals(link.getRawPath())
                || link.getRawFragment() != null || link.getRawQuery() == null || !CODE.matcher(link.getRawQuery()).matches()) {
                return null;
            }
            // The server exchanges this code only with the verifier already in the app's HttpOnly cookie.
            return CALLBACK + "?" + link.getRawQuery();
        } catch (IllegalArgumentException error) {
            return null;
        }
    }

    private static boolean officialHost(URI url) {
        return "https".equals(url.getScheme()) && HOST.equals(url.getHost()) && url.getRawUserInfo() == null
            && (url.getPort() == -1 || url.getPort() == 443);
    }
}
