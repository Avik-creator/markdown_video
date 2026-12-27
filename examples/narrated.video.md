!scene
!duration 2
!background #130a24
!transition fade
!voice "This video is a text file, and so is its voice."
!text
this video is a text file.
size: 2xl
animation: fadeIn

---

!scene
!duration 2
!background #0b1020
!voice "Each scene waits until its narration is finished. Music gets quieter, and captions follow along."
!terminal
typing: true
```
$ markdown-video render narrated.video.md -o narrated.mp4 --voice-provider openai
```
