/*
   StarResidualCleaner.js  --  v3.0
   ------------------------------------------------------------
   Retire le résidu de nébulosité diffuse d'une image "stars-only"
   (issue de StarXTerminator / StarNet2) tout en PRÉSERVANT
   INTÉGRALEMENT les grosses étoiles.

   PRINCIPE
   --------
   1) White top-hat :  tophat = max( source - Opening(source), 0 )
      L'ouverture efface les structures plus petites que l'élément
      structurant (les étoiles) mais conserve le résidu diffus, plus
      large. La soustraction isole donc les étoiles et retire le
      résidu, sans aucune détection ni seuil : pas d'étoile faible
      perdue.

   2) Masque de protection des grosses étoiles :
         final = tophat + masque * (source - tophat)
      Là où masque = 1, la source est restituée à l'identique.
      Ailleurs, le top-hat s'applique normalement.
      Le masque est construit par seuillage des cœurs brillants,
      dilatation pour couvrir tout le profil stellaire, puis
      adoucissement des bords.

   CONTRAINTES PixInsight contournées
   ----------------------------------
   - structureSize est plafonné à 25 : les grands rayons sont
     obtenus par itérations (éroder n fois avec un disque r
     équivaut à éroder une fois avec un disque n*r).
   - Les constantes symboliques d'opérateur se sont révélées peu
     fiables : on utilise les valeurs numériques et on VÉRIFIE le
     comportement mathématique attendu après chaque étape.
   - Aucun PixelMath : arithmétique directe via Image.apply().
   - Aucune transaction beginProcess imbriquée.

   Usage : ouvre ton image stars-only, duplique-la (Ctrl+Shift+D),
   puis Script > Execute Script... > StarResidualCleaner.js
   ------------------------------------------------------------
*/

#feature-id    StarResidualCleaner : Utilities > StarResidualCleaner
#feature-info  Retire le residu de nebulosite en preservant les grosses etoiles

#include <pjsr/Sizer.jsh>
#include <pjsr/FrameStyle.jsh>
#include <pjsr/NumericControl.jsh>
#include <pjsr/StdButton.jsh>
#include <pjsr/StdIcon.jsh>
#include <pjsr/StdCursor.jsh>
#include <pjsr/UndoFlag.jsh>
#include <pjsr/ImageOp.jsh>

#define VERSION "4.0"
#define TITLE   "Star Residual Cleaner"

// Valeurs numériques de l'énumération MorphologicalTransformation.
#define OP_EROSION   0
#define OP_DILATION  1

// Taille maximale d'élément structurant acceptée par PixInsight.
#define MAX_STRUCTURE_SIZE 25

// ---------------------------------------------------------------
// Réglages (ne PAS nommer "Parameters" : identifiant global
// non-configurable réservé par PJSR)
// ---------------------------------------------------------------
function ScriptSettings() {
   this.topHatRadius   = 20;     // rayon effectif du top-hat (px)
   this.redChannelOnly = false;  // limiter la soustraction au canal rouge

   this.protectStars   = true;   // activer la protection des étoiles
   this.protectSigma   = 40;     // largeur du flou de structure (px)
   this.protectThreshold = 0.0003; // niveau au-dessus duquel la protection est totale
   this.keepMask       = false;  // laisser la fenêtre du masque ouverte

   this.save = function() {
      Parameters.set("topHatRadius", this.topHatRadius);
      Parameters.set("redChannelOnly", this.redChannelOnly);
      Parameters.set("protectStars", this.protectStars);
      Parameters.set("protectSigma", this.protectSigma);
      Parameters.set("protectThreshold", this.protectThreshold);
      Parameters.set("keepMask", this.keepMask);
   };
   this.load = function() {
      if (Parameters.has("topHatRadius"))     this.topHatRadius = Parameters.getInteger("topHatRadius");
      if (Parameters.has("redChannelOnly"))   this.redChannelOnly = Parameters.getBoolean("redChannelOnly");
      if (Parameters.has("protectStars"))     this.protectStars = Parameters.getBoolean("protectStars");
      if (Parameters.has("protectSigma"))     this.protectSigma = Parameters.getReal("protectSigma");
      if (Parameters.has("protectThreshold")) this.protectThreshold = Parameters.getReal("protectThreshold");
      if (Parameters.has("keepMask"))         this.keepMask = Parameters.getBoolean("keepMask");
   };
}

var P = new ScriptSettings();
P.load();

// ---------------------------------------------------------------
// Élément structurant circulaire (tableau plat row-major).
// structureWayTable attend [ [ flat ] ].
// Rayon effectif = size/2 : reproduit le motif "Circular Structure"
// natif de PixInsight.
// ---------------------------------------------------------------
function makeCircularStructure(size) {
   var c = (size - 1) / 2;
   var r = size / 2;
   var flat = [];
   for (var y = 0; y < size; ++y)
      for (var x = 0; x < size; ++x) {
         var dx = x - c, dy = y - c;
         flat.push((dx*dx + dy*dy <= r*r) ? 1 : 0);
      }
   return flat;
}

function structureCoverage(flat) {
   var n = 0;
   for (var i = 0; i < flat.length; ++i) if (flat[i]) ++n;
   return n;
}

// Décompose un rayon en (rayon de base <= 12, nb d'itérations).
function decomposeRadius(targetRadius) {
   var maxBase = (MAX_STRUCTURE_SIZE - 1) / 2;
   if (targetRadius <= maxBase)
      return { base: targetRadius, iterations: 1 };
   var iterations = Math.ceil(targetRadius / maxBase);
   var base = Math.ceil(targetRadius / iterations);
   return { base: base, iterations: iterations };
}

// ---------------------------------------------------------------
function runMorphOp(targetView, operatorValue, label, radius) {
   var dec  = decomposeRadius(radius);
   var size = 2 * dec.base + 1;
   var flat = makeCircularStructure(size);

   var mt = new MorphologicalTransformation;
   mt.operator = operatorValue;
   mt.interlacingDistance = 1;
   mt.lowThreshold = 0.000000;
   mt.highThreshold = 0.000000;
   mt.numberOfIterations = dec.iterations;
   mt.amount = 1.00;
   mt.selectionPoint = 0.50;
   mt.structureName = "";
   mt.structureSize = size;
   mt.structureWayTable = [ [ flat ] ];

   Console.writeln("  " + label + " : élément " + size + "x" + size +
                   " x " + dec.iterations + " iter (rayon effectif " +
                   (dec.base * dec.iterations) + "px, " +
                   structureCoverage(flat) + " éléments)");

   if (!mt.executeOn(targetView, false)) {
      Console.criticalln("  Échec : " + label);
      return null;
   }
   return targetView.image.mean();
}

function gaussianBlur(targetView, sigma) {
   var cv = new Convolution;
   cv.mode = 0;              // 0 = Parametric (valeur numérique explicite)
   cv.sigma = sigma;
   cv.shape = 2.00;
   cv.aspectRatio = 1.00;
   cv.rotationAngle = 0.00;
   return cv.executeOn(targetView, false);
}

// ---------------------------------------------------------------
function duplicateView(view, newId) {
   var w = new ImageWindow(
      view.image.width, view.image.height,
      view.image.numberOfChannels,
      view.window.bitsPerSample,
      view.window.isFloatSample,
      view.image.isColor,
      newId
   );
   w.mainView.beginProcess(UndoFlag_NoSwapFile);
   w.mainView.image.assign(view.image);
   w.mainView.endProcess();
   w.show();
   return w;
}

// ---------------------------------------------------------------
// Construit le masque de protection des étoiles.
//
// APPROCHE : masque DOUX suivant le profil de luminosité.
//     masque = clip( flou(source, sigma) / seuil , 0, 1 )
//
// Un masque binaire dilaté (disque à bord franc) échoue ici : les
// auréoles stellaires s'étendent sur ~100px et décroissent
// continûment, donc tout disque de rayon fini coupe l'auréole net
// et laisse un "pâté" lumineux à bord visible. En floutant
// fortement la source puis en normalisant, le masque épouse
// naturellement le profil de l'étoile : il vaut 1 sur tout le
// corps et l'auréole, et redescend progressivement vers 0 dans le
// fond. La transition est donc invisible par construction.
// ---------------------------------------------------------------
function buildProtectionMask(origWin) {
   Console.writeln("Construction du masque de protection (profil doux)...");

   var maskWin  = duplicateView(origWin.mainView, origWin.mainView.id + "_protmask");
   var maskView = maskWin.mainView;

   // 1) Flou large : étale chaque étoile sur toute son auréole.
   Console.writeln("  flou de structure (sigma=" + P.protectSigma + ")...");
   if (!gaussianBlur(maskView, P.protectSigma)) {
      Console.criticalln("  Le flou du masque a échoué.");
      maskWin.forceClose();
      return null;
   }

   // 2) Normalisation par le seuil puis écrêtage : tout ce qui
   //    dépasse le seuil devient une protection totale (=1), le
   //    reste forme une rampe continue vers 0.
   maskView.beginProcess(UndoFlag_NoSwapFile);
   maskView.image.apply(1.0 / P.protectThreshold, ImageOp_Mul);
   maskView.image.truncate(0.0, 1.0);
   maskView.endProcess();

   Console.writeln("  masque prêt : max=" + maskView.image.maximum().toFixed(4) +
                   "  couverture moyenne=" +
                   (maskView.image.mean() * 100).toFixed(2) + "%");

   if (maskView.image.maximum() <= 0) {
      Console.warningln("  Masque vide : abaisse le seuil de protection.");
      maskWin.forceClose();
      return null;
   }
   return maskWin;
}

// ---------------------------------------------------------------
// Traitement principal
// ---------------------------------------------------------------
function applyTopHat(view) {
   var meanBefore = view.image.mean();
   var maxBefore  = view.image.maximum();
   Console.writeln("Source : moyenne=" + meanBefore.toExponential(6) +
                   "  max=" + maxBefore.toFixed(6));

   // --- Copie intacte de la source (nécessaire au blending) -------
   var origWin  = duplicateView(view, view.id + "_orig_tmp");
   var origView = origWin.mainView;

   // --- Masque de protection (construit AVANT toute modification) --
   var maskWin = null;
   if (P.protectStars) {
      maskWin = buildProtectionMask(origWin);
      if (maskWin === null) {
         Console.warningln("Protection désactivée pour ce run.");
      }
   }

   // --- Ouverture = érosion PUIS dilatation ------------------------
   Console.writeln("Ouverture morphologique (rayon top-hat " + P.topHatRadius + "px)...");
   var openedWin  = duplicateView(view, view.id + "_opened_tmp");
   var openedView = openedWin.mainView;

   function cleanup() {
      openedWin.forceClose();
      origWin.forceClose();
      if (maskWin) {
         if (P.keepMask) {
            maskWin.show();
            Console.writeln("Masque conservé : " + maskWin.mainView.id);
         } else {
            maskWin.forceClose();
         }
      }
   }

   var meanEroded = runMorphOp(openedView, OP_EROSION, "Érosion", P.topHatRadius);
   if (meanEroded === null) { cleanup(); return false; }
   Console.writeln("  -> moyenne après érosion = " + meanEroded.toExponential(6));

   if (meanEroded >= meanBefore) {
      Console.criticalln("ARRÊT : l'érosion n'a pas fait baisser la moyenne.");
      Console.criticalln("L'opérateur " + OP_EROSION + " n'est pas une érosion ici.");
      Console.criticalln("La vue " + view.id + " est INTACTE.");
      cleanup(); return false;
   }

   var meanOpened = runMorphOp(openedView, OP_DILATION, "Dilatation", P.topHatRadius);
   if (meanOpened === null) { cleanup(); return false; }
   Console.writeln("  -> moyenne après dilatation = " + meanOpened.toExponential(6));

   if (meanOpened < meanEroded) {
      Console.criticalln("ARRÊT : la dilatation n'a pas remonté la moyenne.");
      Console.criticalln("La vue " + view.id + " est INTACTE.");
      cleanup(); return false;
   }

   var delta = meanBefore - meanOpened;
   if (delta <= 0 || Math.abs(delta) < meanBefore * 1e-9) {
      Console.criticalln("ARRÊT : l'ouverture n'a rien retiré.");
      Console.criticalln("La soustraction donnerait une image noire : rien n'a été appliqué.");
      Console.criticalln("La vue " + view.id + " est INTACTE.");
      cleanup(); return false;
   }
   Console.writeln("Ouverture validée : retire " +
                   (delta / meanBefore * 100).toFixed(2) + "% de la moyenne.");

   // --- Soustraction : view devient le top-hat ---------------------
   Console.writeln("Soustraction (top-hat)...");
   view.beginProcess(UndoFlag_NoSwapFile);
   if (P.redChannelOnly && view.image.isColor) {
      view.image.firstSelectedChannel = 0;
      view.image.lastSelectedChannel  = 0;
      openedView.image.firstSelectedChannel = 0;
      openedView.image.lastSelectedChannel  = 0;
   }
   view.image.apply(openedView.image, ImageOp_Sub);
   view.image.truncate(0.0, 1.0);
   if (P.redChannelOnly && view.image.isColor) {
      view.image.resetSelections();
      openedView.image.resetSelections();
   }
   view.endProcess();

   var meanTopHat = view.image.mean();
   Console.writeln("  top-hat brut : moyenne=" + meanTopHat.toExponential(6));

   // --- Restitution des grosses étoiles ----------------------------
   // final = tophat + masque * (source - tophat)
   if (maskWin !== null) {
      Console.writeln("Restitution des grosses étoiles...");

      // openedWin n'est plus utile : on le recycle comme tampon.
      var buf = openedView;
      buf.beginProcess(UndoFlag_NoSwapFile);
      buf.image.assign(origView.image);          // buf = source
      buf.image.apply(view.image, ImageOp_Sub);  // buf = source - tophat
      buf.image.truncate(0.0, 1.0);
      buf.image.apply(maskWin.mainView.image, ImageOp_Mul);  // buf *= masque
      buf.endProcess();

      view.beginProcess(UndoFlag_NoSwapFile);
      view.image.apply(buf.image, ImageOp_Add);   // final = tophat + restitution
      view.image.truncate(0.0, 1.0);
      view.endProcess();

      Console.writeln("  restitution appliquée.");
   }

   // --- Bilan -------------------------------------------------------
   var meanAfter = view.image.mean();
   var maxAfter  = view.image.maximum();
   Console.writeln("");
   Console.writeln("Résultat : moyenne=" + meanAfter.toExponential(6) +
                   "  max=" + maxAfter.toFixed(6));

   cleanup();

   if (maxAfter <= 0) {
      Console.criticalln("ATTENTION : image entièrement noire. Annule avec Ctrl+Z.");
      return false;
   }

   Console.writeln("<b>Terminé.</b> Signal conservé : " +
                   (meanAfter / meanBefore * 100).toFixed(2) + "% de la moyenne d'origine.");
   if (P.protectStars && maskWin !== null)
      Console.writeln("Les grosses étoiles sont restituées à l'identique.");
   return true;
}

// ---------------------------------------------------------------
// Interface
// ---------------------------------------------------------------
function CleanerDialog() {
   this.__base__ = Dialog;
   this.__base__();
   var dlg = this;

   this.windowTitle = TITLE + " v" + VERSION;

   this.helpLabel = new Label(this);
   this.helpLabel.frameStyle = FrameStyle_Box;
   this.helpLabel.margin = 6;
   this.helpLabel.wordWrapping = true;
   this.helpLabel.useRichText = true;
   this.helpLabel.text =
      "<b>Retire le résidu de nébulosité d'une image stars-only.</b><br>" +
      "Méthode : white top-hat, déterministe, aucune étoile faible perdue.<br>" +
      "La <b>protection</b> utilise un masque doux épousant le profil des " +
      "étoiles : leurs auréoles sont restituées à l'identique, sans bord " +
      "visible.<br>" +
      "L'image est modifiée en place : duplique-la avant (Ctrl+Shift+D).";

   this.targetLabel = new Label(this);
   this.targetLabel.text = "Image stars-only :";
   this.targetLabel.textAlignment = TextAlign_Right | TextAlign_VertCenter;

   this.targetCombo = new ViewList(this);
   this.targetCombo.getAll();
   if (ImageWindow.activeWindow && !ImageWindow.activeWindow.isNull)
      this.targetCombo.currentView = ImageWindow.activeWindow.currentView;

   this.targetSizer = new HorizontalSizer;
   this.targetSizer.spacing = 6;
   this.targetSizer.add(this.targetLabel);
   this.targetSizer.add(this.targetCombo, 100);

   // --- Top-hat ---
   this.radiusCtrl = new NumericControl(this);
   this.radiusCtrl.label.text = "Rayon top-hat (px) :";
   this.radiusCtrl.toolTip = "Doit dépasser le rayon des étoiles courantes. " +
      "Les grands rayons sont décomposés automatiquement en itérations.";
   this.radiusCtrl.setRange(2, 60);
   this.radiusCtrl.slider.setRange(2, 60);
   this.radiusCtrl.setPrecision(0);
   this.radiusCtrl.setValue(P.topHatRadius);

   this.redOnlyCheck = new CheckBox(this);
   this.redOnlyCheck.text = "Limiter la soustraction au canal rouge";
   this.redOnlyCheck.checked = P.redChannelOnly;

   this.topHatGroup = new GroupBox(this);
   this.topHatGroup.title = "Top-hat";
   this.topHatGroup.sizer = new VerticalSizer;
   this.topHatGroup.sizer.margin = 6;
   this.topHatGroup.sizer.spacing = 4;
   this.topHatGroup.sizer.add(this.radiusCtrl);
   this.topHatGroup.sizer.add(this.redOnlyCheck);

   // --- Protection ---
   this.protectCheck = new CheckBox(this);
   this.protectCheck.text = "Protéger les étoiles et leurs auréoles";
   this.protectCheck.checked = P.protectStars;

   this.sigmaCtrl = new NumericControl(this);
   this.sigmaCtrl.label.text = "Largeur du profil (sigma) :";
   this.sigmaCtrl.toolTip = "Doit être de l'ordre de l'extension des auréoles " +
      "de tes plus grosses étoiles. 40 couvre une auréole de ~100px.";
   this.sigmaCtrl.setRange(5, 120);
   this.sigmaCtrl.slider.setRange(5, 120);
   this.sigmaCtrl.setPrecision(0);
   this.sigmaCtrl.setValue(P.protectSigma);

   this.thresholdCtrl = new NumericControl(this);
   this.thresholdCtrl.label.text = "Seuil de protection :";
   this.thresholdCtrl.toolTip = "Niveau du profil flouté au-dessus duquel la " +
      "protection devient totale. Plus bas = plus de zones protégées. " +
      "0.0003 protège ~2% de l'image.";
   this.thresholdCtrl.setRange(0.00002, 0.01);
   this.thresholdCtrl.slider.setRange(1, 500);
   this.thresholdCtrl.setPrecision(5);
   this.thresholdCtrl.setValue(P.protectThreshold);

   this.keepMaskCheck = new CheckBox(this);
   this.keepMaskCheck.text = "Conserver le masque à l'écran (vérification)";
   this.keepMaskCheck.checked = P.keepMask;

   this.protectGroup = new GroupBox(this);
   this.protectGroup.title = "Protection des étoiles";
   this.protectGroup.sizer = new VerticalSizer;
   this.protectGroup.sizer.margin = 6;
   this.protectGroup.sizer.spacing = 4;
   this.protectGroup.sizer.add(this.protectCheck);
   this.protectGroup.sizer.add(this.sigmaCtrl);
   this.protectGroup.sizer.add(this.thresholdCtrl);
   this.protectGroup.sizer.add(this.keepMaskCheck);

   this.okButton = new PushButton(this);
   this.okButton.text = "Appliquer";
   this.okButton.icon = this.scaledResource(":/icons/ok.png");
   this.okButton.onClick = function() { dlg.ok(); };

   this.cancelButton = new PushButton(this);
   this.cancelButton.text = "Annuler";
   this.cancelButton.icon = this.scaledResource(":/icons/cancel.png");
   this.cancelButton.onClick = function() { dlg.cancel(); };

   this.buttonSizer = new HorizontalSizer;
   this.buttonSizer.spacing = 6;
   this.buttonSizer.addStretch();
   this.buttonSizer.add(this.okButton);
   this.buttonSizer.add(this.cancelButton);

   this.sizer = new VerticalSizer;
   this.sizer.margin = 8;
   this.sizer.spacing = 6;
   this.sizer.add(this.helpLabel);
   this.sizer.addSpacing(4);
   this.sizer.add(this.targetSizer);
   this.sizer.add(this.topHatGroup);
   this.sizer.add(this.protectGroup);
   this.sizer.add(this.buttonSizer);

   this.adjustToContents();
   this.setFixedSize();
}
CleanerDialog.prototype = new Dialog;

// ---------------------------------------------------------------
function main() {
   Console.hide();

   var dlg = new CleanerDialog();
   if (!dlg.execute())
      return;

   var view = dlg.targetCombo.currentView;
   if (view.isNull) {
      Console.show();
      Console.criticalln("Aucune image sélectionnée.");
      return;
   }

   P.topHatRadius     = dlg.radiusCtrl.value;
   P.redChannelOnly   = dlg.redOnlyCheck.checked;
   P.protectStars     = dlg.protectCheck.checked;
   P.protectSigma     = dlg.sigmaCtrl.value;
   P.protectThreshold = dlg.thresholdCtrl.value;
   P.keepMask         = dlg.keepMaskCheck.checked;
   P.save();

   Console.show();
   Console.writeln("=== " + TITLE + " v" + VERSION + " ===");
   Console.writeln("Cible : " + view.id +
                   " (" + view.image.width + "x" + view.image.height + ")");
   Console.writeln("Top-hat rayon=" + P.topHatRadius + "px" +
                   (P.redChannelOnly ? ", canal rouge uniquement" : ", tous canaux") +
                   (P.protectStars ? " | protection ON" : " | protection OFF"));

   try {
      applyTopHat(view);
   } catch (e) {
      Console.criticalln("Erreur : " + e.message);
   }

   view.window.bringToFront();
}

main();
