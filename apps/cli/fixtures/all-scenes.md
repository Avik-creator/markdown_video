!scene
!duration 1
!transition fade
!background #101820
!text
Every scene type
size: 2xl
animation: slideUp

---

!scene
!duration 1
!transition slide
!background #1b1030
!text
Typed one letter at a time
size: lg
animation: typewriter

---

!scene
!duration 1
!transition wipe
!background #0b1020
!code
highlight: 2
typing: true
```ts
const frame = seek(1)
await capture(frame)
```

---

!scene
!duration 1
!transition zoom
!background #0b1020
!terminal
typing: true
speed: 30
$ npm install
> added 3 packages

---

!scene
!duration 1
!transition magic
!background #000000
!image src:./scene-image.svg fit:contain

---

!scene
!duration 1
!background #101820
!chart type:bar animate:true
Sales: 100
Expenses: 80
Profit: 20

---

!scene
!duration 1
!background #101820
!chart type:line animate:true
Jan: 10
Feb: 35
Mar: 22

---

!scene
!duration 1
!background #101820
!chart type:pie animate:true
Apples: 30
Oranges: 45
Bananas: 25

---

!scene
!duration 1
!background #101820
!chart type:donut animate:true
Apples: 30
Oranges: 45

---

!scene
!duration 1
!background #101820
!diff javascript
  const x = 1;
- const y = 2;
+ const y = 3;

---

!scene
!duration 1
!background #26324a
!mockup device:iphone bg:#ffffff
content: text
color: #111111
Hello from a phone

---

!scene
!duration 1
!background #26324a
!mockup device:browser src:./scene-image.svg

---

!scene
!duration 1
!background #101820
!emoji 🎉 size:2xl animate:bounce

---

!scene
!duration 1
!background #101820
!qr url:https://github.com/Avik-creator/markdown_video label:"Scan me"

---

!scene
!duration 1
!background #101820
!countdown from:3 style:digital color:#ec4899

---

!scene
!duration 1
!background #101820
!countdown from:3 style:circle

---

!scene
!duration 1
!background #101820
!progress value:75 max:100 style:bar animate:true

---

!scene
!duration 1
!background #101820
!progress value:80 style:circle label:"Loading"

---

!scene
!duration 1
!background #101820
!layout split:horizontal
!text
Left side
!code
```ts
const right = true
```

---

!scene
!duration 1
!background #101820
!text
Confetti
!particles type:confetti intensity:high

---

!scene
!duration 1
!background #101820
!text
Camera zoom
!camera zoom:1.5 duration:1s

---

!scene
!duration 1
!background #101820
!text
Look closely
!callout "Important" arrow:down style:warning

---

!scene
!duration 1
!background #101820
!text
With a presenter
!presenter position:bottom-right size:lg shape:circle
