# SPDX-License-Identifier: MIT
# Targeted R8/ProGuard keep rules for PlayOnTV

# Preserve @JavascriptInterface annotations and methods invoked from WebView JS
-keepattributes *Annotation*,JavascriptInterface
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Preserve WebView JS bridge exposed as window.__vsNative
-keep class com.tonoteam.playontv.MainActivity$TvPerfBridge {
    *;
}

# Preserve manifest-registered boot/package-replace BroadcastReceiver
-keep public class com.tonoteam.playontv.AdbHealBootReceiver {
    public <init>();
    public void onReceive(android.content.Context, android.content.Intent);
}
