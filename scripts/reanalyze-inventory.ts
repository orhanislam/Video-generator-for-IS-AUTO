import { readInventory, saveInventory } from "../src/server/storage.js";
import { reclassifyCachedCarGalleryPhotos } from "../src/server/photo-classifier.js";
import { categorizeExtras } from "../src/shared/script-sync.js";
import { calculateCarLeasingQuote } from "../src/shared/leasing-calculator.js";

async function main() {
  const inventory = await readInventory();
  console.log(`[reanalyze] Loaded ${inventory.length} cars from inventory.json`);

  const updated = [];
  for (const car of inventory) {
    console.log(`\n=== ${car.id}: ${car.title.split("/")[0].trim()} ===`);
    const reanalyzed = await reclassifyCachedCarGalleryPhotos(car.photos || []);
    const mergedExtras = [
      ...(car.extras || []),
      ...(car.exteriorExtras || []),
      ...(car.interiorExtras || []),
    ];
    const cleanCat = categorizeExtras(mergedExtras);
    const quote = calculateCarLeasingQuote(car);

    const extCount = reanalyzed.photos.filter((p) => p.zone === "exterior").length;
    const intCount = reanalyzed.photos.filter((p) => p.zone === "interior").length;
    const tagSummary = reanalyzed.photos
      .map((p) => `${p.shotTag}(${Math.round(p.zoneConfidence * 100)}%)`)
      .join(", ");

    console.log(`Photos: ${extCount} EXT / ${intCount} INT | Outdoor=${reanalyzed.isOutdoorDaylight} (${reanalyzed.outdoorConfidence})`);
    console.log(`Tags:   ${tagSummary}`);
    console.log(`EXT extras: ${JSON.stringify(cleanCat.exteriorExtras.slice(0, 6))}`);
    console.log(`INT extras: ${JSON.stringify(cleanCat.interiorExtras.slice(0, 6))}`);
    console.log(`Leasing (${quote.vatMode}): Price=${quote.priceBadgeText} | 20% Down=${quote.downPaymentValueText} | Monthly=${quote.monthlyValueText}`);

    updated.push({
      ...car,
      exteriorExtras: cleanCat.exteriorExtras,
      interiorExtras: cleanCat.interiorExtras,
      photos: reanalyzed.photos,
      isOutdoorDaylight: reanalyzed.isOutdoorDaylight,
      outdoorConfidence: reanalyzed.outdoorConfidence,
      outdoorSummary: reanalyzed.outdoorSummary,
    });
  }

  await saveInventory(updated);
  console.log(`\n[reanalyze] ✔ Saved updated inventory.json (${updated.length} cars).`);
}

main().catch((err) => {
  console.error("[reanalyze] Failed:", err);
  process.exit(1);
});
