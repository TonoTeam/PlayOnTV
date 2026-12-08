# Third-Party Software & Asset Notices

PlayOnTV bundles or builds with the following third-party software libraries, sample motion game, and build tools. All items retain their original copyrights and licenses.

## Upstream Motion Game & Protocol Attribution

| Component | License / Origin | Location / Upstream |
| --- | --- | --- |
| Built-in Motion Tennis (`tennis`, `shared`) & VoiceStick Protocol v2 compatibility | Upstream open-source project | `games/` — adapted from <https://github.com/78/voicestick-games> & <https://github.com/78/voicestick> |

## Runtime & Vendored JavaScript Libraries

| Component | Version | License | Location / Upstream |
| --- | --- | --- | --- |
| Three.js (`three` + JSM addons) | `0.170.0` (`r170`) | MIT | `tv-app/app/src/main/assets/vendor/three/` — <https://github.com/mrdoob/three.js> |
| ES Module Shims | `1.10.0` | MIT | `tv-app/app/src/main/assets/vendor/es-module-shims.js` — <https://github.com/guybedford/es-module-shims> |
| Draco WASM Decoder | Three.js bundled | Apache-2.0 | `games/shared/draco/` — <https://github.com/google/draco> |

## Build & Test Tooling

| Component | Version | License | Location / Upstream |
| --- | --- | --- | --- |
| esbuild | `0.28.2` | MIT | Pinned in `tv-app/scripts/package.json` — <https://github.com/evanw/esbuild> |
| AndroidX Core KTX (`androidx.core:core-ktx`) | `1.15.0` | Apache-2.0 | Pinned in `tv-app/gradle/libs.versions.toml` — <https://developer.android.com/jetpack/androidx> |
| AndroidX AppCompat (`androidx.appcompat:appcompat`) | `1.7.0` | Apache-2.0 | Pinned in `tv-app/gradle/libs.versions.toml` — <https://developer.android.com/jetpack/androidx> |
| AndroidX WebKit (`androidx.webkit:webkit`) | `1.12.1` | Apache-2.0 | Pinned in `tv-app/gradle/libs.versions.toml` — <https://developer.android.com/jetpack/androidx> |
| JUnit 4 (`junit:junit`, test-only) | `4.13.2` | EPL-1.0 | Pinned in `tv-app/gradle/libs.versions.toml` — <https://github.com/junit-team/junit4> |
