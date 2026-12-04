package org.plainhand.app;

import org.json.JSONArray;
import org.junit.Test;

import static org.junit.Assert.*;

public class AndroidProductionTest {
    @Test
    public void picksHighestPublishedStableVersionWithAnUploadedApk() throws Exception {
        JSONArray releases = new JSONArray("""
            [
              {"tag_name":"v2.0.0","assets":[]},
              {"tag_name":"v1.20.0","draft":true,"assets":[{"name":"Plainhand-1.20.0.apk","state":"uploaded"}]},
              {"tag_name":"v1.11.0","prerelease":true,"assets":[{"name":"Plainhand-1.11.0.apk","state":"uploaded"}]},
              {"tag_name":"v1.10.1","assets":[{"name":"Plainhand-1.10.1.apk","state":"new"}]},
              {"tag_name":"v1.2.9","assets":[{"name":"Plainhand-1.2.9.apk","state":"uploaded"}]},
              {"tag_name":"v1.10.0","assets":[{"name":"Plainhand-1.10.0.apk","state":"uploaded"}]},
              {"tag_name":"v01.10.2","assets":[{"name":"Plainhand-01.10.2.apk","state":"uploaded"}]}
            ]
            """);
        assertEquals("v1.10.0", AndroidUpdatesPlugin.newestApk(releases));
        assertEquals(11000, AndroidUpdatesPlugin.versionCode("v1.10.0"));
        assertNull(AndroidUpdatesPlugin.newestApk(new JSONArray()));
    }

    @Test
    public void routesOnlyAnOfficialPkceCallbackIntoTheApp() {
        String origin = "https://plainhand-cloud.vercel.app";
        String code = origin + "/auth/callback?code=1234-abcd";
        assertEquals(code, HostedSignIn.callback(code, origin));
        assertNull(HostedSignIn.callback(code, "http://10.0.2.2:3000"));
        assertNull(HostedSignIn.callback(origin + ".example/auth/callback?code=valid", origin));
        assertNull(HostedSignIn.callback(origin + ":8443/auth/callback?code=valid", origin));
        assertNull(HostedSignIn.callback(origin + "/auth/callback?token_hash=anything", origin));
        assertNull(HostedSignIn.callback(code + "&next=https://example.com", origin));
        assertNull(HostedSignIn.callback(code + "#anything", origin));
    }
}
