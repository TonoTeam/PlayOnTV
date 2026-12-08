# SPDX-License-Identifier: MIT
# Targeted R8/ProGuard keep rules for PlayOnTV

# Preserve @JavascriptInterface annotations and methods invoked from WebView JS
-keepattributes *Annotation*,JavascriptInterface
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Preserve WebView JS bridge exposed as window.__vsNative
-keep class com.voicestick.tv.MainActivity$TvPerfBridge {
    *;
}

# Preserve manifest-registered boot/STR BroadcastReceiver
-keep public class com.voicestick.tv.AdbHealBootReceiver {
    public <init>();
    public void onReceive(android.content.Context, android.content.Intent);
}

# Keep JSON & AndroidX WebKit reflective/interop surfaces intact
-keep class org.json.** { *; }
-keep class androidx.webkit.** { *; }
-dontwarn org.json.**
-dontwarn androidx.webkit.**
