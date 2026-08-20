# StarResidualCleaner

A PixInsight (PJSR) script that removes residual diffuse nebulosity from a
*stars-only* image — the one produced by StarXTerminator or StarNet2 —
**without degrading the stars or their halos**.

![PixInsight](https://img.shields.io/badge/PixInsight-1.8%2B-blue)
![License](https://img.shields.io/badge/license-MIT-green)

*[Version française](README.md)*

---

## The problem

When you separate stars from the background with StarXTerminator or StarNet2,
the *stars-only* image never contains stars alone. Residual diffuse nebulosity
remains — often reddish in Hα — that the algorithm failed to assign to the
background. On recombination with the *starless* image, this residual adds to
the background already present and muddies the result.

Cleaning it naively runs into two very concrete traps:

- **A star mask clips faint stars.** `StarMask` classifies part of the small
  stars as noise and excludes them from the mask. In our measurements, this
  kind of masking dropped the number of stellar pixels from 28,000 to 9,200 —
  **67 % of the stars lost**, the faintest ones first.
- **A raw top-hat amputates large stars.** The halo of a bright star extends
  over a hundred pixels or so: mathematically, that is a "large structure", and
  therefore exactly what a top-hat is designed to remove. Without protection,
  only a saturated core survives.

## Approach

The script combines two complementary mechanisms.

### 1. Morphological white top-hat

```
tophat = max( source − Opening(source), 0 )
```

Morphological opening erases every structure smaller than its structuring
element — the stars — while preserving larger structures — the diffuse
residual. The subtraction therefore isolates the stars and removes the
residual.

The decisive advantage: **the operation is purely deterministic**. There is no
star detection, no significance threshold, no noise/signal classification. No
faint star can be lost to a badly tuned classifier.

### 2. Soft-profile protection mask

The top-hat alone would destroy the halos. The protection restores them:

```
mask  = clip( blur(source, σ) / threshold , 0, 1 )
final = tophat + mask × (source − tophat)
```

Where the mask equals 1, the source is restored identically; elsewhere, the
top-hat applies normally.

What matters is the **shape** of the mask. A dilated binary mask — a disk with
a hard edge — fails here: the halo decays continuously over more than 100 px,
so any finite-radius disk cuts it off abruptly and leaves a bright "blob" with
a visible edge. By heavily blurring the source and then normalising, the mask
follows the actual profile of each star: full over the body and halo, tapering
gradually into the background. **The transition is invisible by construction.**

## Measured results

Measurements on a real 6248 × 4169 16-bit image, top-hat radius 20, σ = 40,
threshold = 0.0003. Fraction of the halo preserved as a function of distance
from the star centre:

| Radius (px) | 5 | 10 | 20 | 30 | 40 | 50 | 70 | 90 | 160 |
|---|---|---|---|---|---|---|---|---|---|
| **Without protection** | 93 % | — | 26 % | 6 % | 10 % | 10 % | 17 % | 54 % | 100 % |
| **With protection** | **100 %** | **100 %** | **100 %** | **100 %** | **100 %** | **100 %** | **100 %** | **100 %** | 99.8 % |

Cleaning remains targeted and effective: on the same image, removal affects
113,538 pixels in the red channel versus 8,737 in green and 6,216 in blue — a
factor of 13 in favour of red, consistent with the Hα cast being targeted. The
mask covers only ~2 % of the image area.

## Installation

```bash
git clone https://github.com/<your-account>/StarResidualCleaner.git
```

In PixInsight: **Script → Feature Scripts… → Add**, point to the folder
containing `StarResidualCleaner.js`, then restart PixInsight. The script then
appears under **Script → Utilities → StarResidualCleaner**.

Alternatively, without installing, from the Process Console:

```
run -x=auto "/path/to/StarResidualCleaner.js"
```

## Usage

1. Open the *stars-only* image from StarXTerminator / StarNet2.
2. **Duplicate it** (`Ctrl+Shift+D`) — the script works in place.
3. Run the script, set the parameters, click **Apply**.

> Test on a preview first (`View → New Preview`): the view selector accepts
> previews, and processing is far faster there than at full resolution.

### Parameters

**Top-hat**

| Parameter | Default | Range | Purpose |
|---|---|---|---|
| Top-hat radius | 20 px | 2 – 60 | Size of the structuring element. Must exceed the radius of ordinary stars. |
| Red channel only | off | — | Restricts subtraction to the R channel, if the residual is purely Hα. |

**Star protection**

| Parameter | Default | Range | Purpose |
|---|---|---|---|
| Protect stars | on | — | Enables the restoration mask. |
| Profile width (σ) | 40 | 5 – 120 | Blur extent. σ = 40 covers a halo of roughly 100 px. |
| Protection threshold | 0.0003 | 0.00002 – 0.01 | Level above which protection is total. Lower = more area protected. |
| Keep mask | off | — | Leaves the mask window open for visual inspection. |

### Tuning

- **Large stars amputated, or halo with a visible edge** → increase σ, or lower
  the protection threshold.
- **Residual not cleaned enough** → raise the protection threshold (0.0005 to
  0.0008), which shrinks the protected area. Watch the halos, whose protection
  tightens accordingly.
- **Top-hat radius**: it should exceed ordinary stars without trying to cover
  the largest ones — that is the mask's job. Above 12 px, the script
  automatically decomposes the radius into several iterations (see below).

## Safety and diagnostics

The script verifies the mathematical behaviour of each step and **refuses to
write if an inconsistent result is detected**, leaving the view untouched:

- erosion must lower the mean (anti-extensive operator);
- dilation must raise it (extensive operator);
- the opening must stay below the source, otherwise the subtraction would
  produce a black image.

The console reports statistics at each step (mean, maximum, percentage
removed), so the effect of the treatment can be verified objectively rather
than relying on visual impression alone.

## Implementation notes

Several PJSR API quirks had to be worked around. They are documented here
because they are far from obvious and may help other script authors.

- **`Parameters` is a non-configurable global identifier.** Declaring a
  function by that name breaks `NumericControl.jsh` with
  `TypeError: can't redefine non-configurable property 'Parameters'`, and the
  JS engine keeps the offending definition until PixInsight is restarted. The
  script names its settings class `ScriptSettings`.
- **`structureSize` is capped at 25.** Radii above 12 are obtained through
  iterations: eroding *n* times with a disk of radius *r* is equivalent to
  eroding once with a disk of radius *n × r* (Minkowski additivity for convex
  elements). The decomposition is automatic.
- **`structureWayTable` expects `[ [ flat_array ] ]`**, the flat array holding
  `size × size` values in row-major order. The disk's effective radius is
  `size / 2`, which reproduces the native "Circular Structure" pattern exactly.
- **Symbolic operator constants are not reliable.** The script uses numeric
  values (`0` = erosion, `1` = dilation) and composes the opening itself rather
  than depending on the `Opening` constant. The statistical checks above
  validate that choice at runtime.
- **No PixelMath.** Arithmetic goes through `Image.apply(img, ImageOp_*)`,
  which avoids view resolution by name, string expressions and per-channel
  mode.
- **No nested transactions.** Wrapping `executeOn()` inside an outer
  `beginProcess()` on the same view silently discards the write. Each step
  manages its own transaction.

## Known limitations

- Residual lying **beneath protected stars** stays in place. This is harmless
  in practice: that background is carried by the *starless* image on
  recombination.
- Stellar halos and diffuse residual have similar spatial scales (~100 px
  versus ~120 px in our measurements). Separation therefore rests on the
  protection mask, not on the top-hat alone — hence the importance of tuning σ
  and the threshold.
- The script modifies the image **in place**. Duplicate before processing.
- Full-resolution processing takes from a few tens of seconds to a few minutes
  depending on radius and image size.

## Recommended workflow

```
Integration (linear)
    ↓
DBE / ABE
    ↓
Stretch
    ↓
StarXTerminator  →  starless  +  stars-only
                                     ↓
                          StarResidualCleaner
                                     ↓
        Recombination (PixelMath: starless + stars)
```

Note: `NarrowbandNormalization` is applied to the **stretched** image, and
preferably a *starless* one — not to linear data.

## License

MIT.
