export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

// which dish veg_types each diet may eat
const ALLOWED: Record<Diet, string[]> = {
  veg: ["veg"],
  jain: ["veg"], // plus jain_friendly flag, checked below
  eggetarian: ["veg", "egg"],
  nonveg: ["veg", "egg", "nonveg"],
};

export function dietAllows(diet: Diet, dish: { veg_type: string; jain_friendly: boolean }) {
  if (!ALLOWED[diet]?.includes(dish.veg_type)) return false;
  if (diet === "jain" && !dish.jain_friendly) return false;
  return true;
}

export function allergenHits(userAllergens: string[], dishAllergens: string[]) {
  const u = new Set(userAllergens.map((a) => a.toLowerCase().trim()));
  return dishAllergens.filter((a) => u.has(a.toLowerCase().trim()));
}