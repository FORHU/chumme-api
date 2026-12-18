import { Prisma } from "@prisma/client";

export interface CategoryBrowseOptions {
  limit?: number;
  after?: string;
  country?: string;
  search?: string;
  bounds?: [number, number, number, number];
}

/** Bounded discovery: a map or search must never load the entire seed catalogue. */
export function categoryBrowseFilters(
  options: CategoryBrowseOptions,
): Prisma.ChummeCategoryWhereInput[] {
  const filters: Prisma.ChummeCategoryWhereInput[] = [];
  if (options.country)
    filters.push({ targetCountries: { has: options.country } });
  if (options.search)
    filters.push({ name: { contains: options.search, mode: "insensitive" } });
  if (options.bounds) {
    const [west, south, east, north] = options.bounds;
    const longitude = (
      minimum: number,
      maximum: number,
    ): Prisma.ChummeCategoryDesignWhereInput => ({
      AND: [
        { position: { path: ["x"], gte: minimum } },
        { position: { path: ["x"], lte: maximum } },
      ],
    });
    filters.push({
      chummeVisualDesign: {
        is: {
          AND: [
            { position: { path: ["y"], gte: south } },
            { position: { path: ["y"], lte: north } },
            west <= east
              ? longitude(west, east)
              : { OR: [longitude(west, 180), longitude(-180, east)] },
          ],
        },
      },
    });
  }
  return filters;
}

export function parseCategoryBounds(
  value: string,
): [number, number, number, number] {
  const parts = value.split(",");
  const values = parts.map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !part.trim()) ||
    values.some((value) => !Number.isFinite(value)) ||
    Math.abs(values[0]) > 180 ||
    Math.abs(values[2]) > 180 ||
    Math.abs(values[1]) > 90 ||
    Math.abs(values[3]) > 90 ||
    values[1] > values[3]
  ) {
    throw new Error(
      "bounds must be west,south,east,north in valid longitude/latitude ranges",
    );
  }
  return values as [number, number, number, number];
}
