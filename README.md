# LyricSwap (prototype)

Mobile-friendly local web app jahan aap **song + naye lyrics** dekar un lyrics ko song ki timing par fit kar sakte hain, preview video bana sakte hain, aur production voice-conversion model ke liye pipeline ready rakh sakte hain.

> Important: **Original singer jaisi awaaz** generate karna sirf tab karein jab aapke paas rights/permission ho. Real singer voice cloning bina permission legal/ethical risk ho sakta hai.

## Ye prototype kya karta hai
- Song upload (audio/video)
- Duration detect (ffprobe)
- Lyrics ko auto-fit (duration/segments ke hisaab se line timing)
- Timing editor (start/end/text edit)
- Best-effort vocal separation (`demucs` agar installed ho)
- Demo guide vocal (Windows TTS) + instrumental mix
- Preview video + lyrics `.vtt/.srt` export

## Ye prototype kya *nahi* karta (abhi)
- Real "original singer jaisa" singing synthesis/voice conversion out-of-the-box.
  Iske liye backend me model plug karna hoga (neeche).

## Run

```powershell
cd "C:\Users\admin\Documents\Default Project\lyric-swap-app"
node server/index.js
```

Phir browser me open karein: http://localhost:8787

## Original singer jaisi awaaz (production integration)

Recommended pipeline:
1. **Demucs** se `vocals.wav` + `no_vocals.wav` nikalo.
2. **Alignment**: original vocal se phoneme/timing nikalo (WhisperX/MFA/joint alignment).
3. **Lyric fit (LLM)**: naye lyrics ko same syllable/beat budget me rewrite karo.
4. **Singing generation**: naye lyrics ka guide vocal banao (TTS/SVS) ya singer ko gawa lo.
5. **Voice conversion**: guide vocal ko target singer/reference voice timbre me convert karo (RVC / So-VITS-SVC / OpenVoice-style pipeline, self-hosted ya licensed API).
6. **Mix/master**: converted vocal + instrumental.

Is prototype me `server/index.js` ke `/api/generate` handler me `original_singer_clone` mode ka hook hai — yahin apna model/API call add karein.

## Mobile par chalana
1. Phone aur PC **same Wi-Fi** se connect hon.
2. PC par `START-MOBILE.bat` double-click karein — wo LAN IP dikhayega, jaise `http://192.168.1.15:8787`.
3. Phone browser (Chrome) me wo URL kholein.
4. Chrome menu → **"Add to Home screen"** / **"Install app"** dabayein → phone par app icon ban jayega (PWA ready).

Agar phone par URL na khule: Windows Defender Firewall → *Inbound rules* → port **8787** allow karein, ya pehli baar firewall prompt par **Allow** dabayein.

> Note: HTTP (https nahi) par PWA install kuch phones par limited hota hai; browser me chalna hamesha kaam karega.

## Mobile app banana (native APK)
- Is web app ko **Capacitor** se Android APK bana sakte hain (`npx cap init`, `npx cap add android`), par uske liye Android Studio + Java chahiye.
- Heavy kaam (separation/voice conversion) phone par nahi, server/GPU par rakhein.
- App sirf upload, lyrics edit, status, preview/download dikhaye.

## PC band karke phone par chalana (Cloud)
PC band karne ke liye app ko internet par deploy karna padega. Is project me deploy files ready hain:
- `Dockerfile` — Node + ffmpeg + fonts (+ optional Demucs)
- `fly.toml` — Fly.io (persistent volume `/data`, HTTPS URL milta hai)
- `render.yaml` — Render (Docker web service)

**Fly.io par quick deploy (PC chalte waqt ek baar):**
```powershell
# 1) flyctl install: https://fly.io/docs/flyctl/install/
fly launch --no-deploy
fly volumes create lyricswap_data --region sin --size 1
fly deploy
fly open
```
Uske baad jo `https://lyric-swap.fly.dev` jaisa URL mile, wo **phone me save** kar lo. PC band kar do, phone se kabhi bhi chalega.

**Render par:** repo GitHub par push karein → New Web Service → `render.yaml` auto-detect → Deploy. Free tier sleep karta hai aur disk temporary hota hai, isliye generated files thodi der baad expire ho sakte hain; Fly volume zyada reliable hai.

**Important limits:**
- Free/cheap cloud CPU par Demucs/voice-conversion slow ho sakta hai. Build arg `INSTALL_DEMUCS=1` tabhi use karein jab 2GB+ RAM/machine ho.
- **Original singer jaisi awaaz** ke liye GPU server (RunPod/Modal) + licensed voice model chahiye; ye basic cloud deploy sirf lyric-fit/preview flow chalayega.
- Upload size limit server me ~80 MB hai; cloud proxy bhi limit laga sakte hain.

## Dependencies
- Node.js (server)
- FFmpeg/ffprobe (audio/video handling) — already useful
- Optional: `python -m pip install demucs` for separation
