import type { Dish, PrismaClient, Restaurant } from '@prisma/client';
import { ApiError } from '../api/errors.js';

export interface CommerceProfile {
  diet: string;
  allergens: string[];
  city: string;
  latitude: number;
  longitude: number;
}

export interface RestaurantSearchFilters {
  cuisine?: string;
  vegetarianOnly?: boolean;
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
}

export function isDishAllowed(dish: Pick<Dish, 'vegType' | 'jainFriendly' | 'allergens'>, profile: CommerceProfile): boolean {
  const allowedByDiet =
    profile.diet === 'jain'
      ? dish.vegType === 'veg' && dish.jainFriendly
      : profile.diet === 'veg'
        ? dish.vegType === 'veg'
        : profile.diet === 'eggetarian'
          ? dish.vegType === 'veg' || dish.vegType === 'egg'
          : profile.diet === 'nonveg';

  if (!allowedByDiet || !Array.isArray(dish.allergens)) {
    return false;
  }

  const userAllergens = new Set(profile.allergens.map(normalizeAllergen));
  return dish.allergens.every((allergen) => {
    if (typeof allergen !== 'string' || allergen.trim().length === 0) {
      return false;
    }
    return !userAllergens.has(normalizeAllergen(allergen));
  });
}

export function distanceInKilometers(
  from: Pick<CommerceProfile, 'latitude' | 'longitude'>,
  to: Pick<Restaurant, 'latitude' | 'longitude'>,
): number {
  const radians = (degrees: number): number => (degrees * Math.PI) / 180;
  const latitudeDelta = radians(to.latitude - from.latitude);
  const longitudeDelta = radians(to.longitude - from.longitude);
  const fromLatitude = radians(from.latitude);
  const toLatitude = radians(to.latitude);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(fromLatitude) * Math.cos(toLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

export function estimateTravelMinutes(
  from: Pick<CommerceProfile, 'latitude' | 'longitude'>,
  to: Pick<Restaurant, 'latitude' | 'longitude'>,
): number {
  const averageSpeedKmPerHour = 20;
  return Math.ceil((distanceInKilometers(from, to) / averageSpeedKmPerHour) * 60);
}

export function estimateDeliveryMinutes(
  prepMinutes: number,
  from: Pick<CommerceProfile, 'latitude' | 'longitude'>,
  to: Pick<Restaurant, 'latitude' | 'longitude'>,
): number {
  return prepMinutes + estimateTravelMinutes(from, to);
}

export function isRestaurantOpenNow(
  restaurant: Pick<Restaurant, 'isOpen' | 'openHours'>,
  now: Date = new Date(),
): boolean {
  if (!restaurant.isOpen) {
    return false;
  }

  const match = restaurant.openHours.match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
  if (!match) {
    return false;
  }
  const [, openHourText, openMinuteText, closeHourText, closeMinuteText] = match;
  const openHour = Number(openHourText);
  const openMinute = Number(openMinuteText);
  const closeHour = Number(closeHourText);
  const closeMinute = Number(closeMinuteText);
  if (
    openHour > 23 ||
    closeHour > 24 ||
    openMinute > 59 ||
    closeMinute > 59 ||
    (closeHour === 24 && closeMinute !== 0)
  ) {
    return false;
  }

  const istParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(istParts.find((part) => part.type === 'hour')?.value);
  const minute = Number(istParts.find((part) => part.type === 'minute')?.value);
  const currentMinutes = hour * 60 + minute;
  const openMinutes = openHour * 60 + openMinute;
  const closeMinutes = closeHour * 60 + closeMinute;

  return closeMinutes < openMinutes
    ? currentMinutes >= openMinutes || currentMinutes < closeMinutes
    : currentMinutes >= openMinutes && currentMinutes < closeMinutes;
}

export async function getCommerceProfile(prisma: PrismaClient, userId: string): Promise<CommerceProfile> {
  const profile = await prisma.user.findUnique({
    where: { id: userId },
    select: { diet: true, allergens: true, city: true, latitude: true, longitude: true },
  });
  if (!profile) {
    throw new ApiError(404, 'USER_NOT_FOUND', 'User profile was not found');
  }
  return profile;
}

export async function searchRestaurants(
  prisma: PrismaClient,
  userId: string,
  filters: RestaurantSearchFilters,
) {
  const profile = await getCommerceProfile(prisma, userId);
  const restaurants = await prisma.restaurant.findMany({
    where: {
      city: profile.city,
      ...(filters.cuisine ? { cuisine: { contains: filters.cuisine, mode: 'insensitive' } } : {}),
      ...(filters.minRating === undefined ? {} : { rating: { gte: filters.minRating } }),
    },
    include: { dishes: true },
    orderBy: [{ rating: 'desc' }, { id: 'asc' }],
  });

  return restaurants.flatMap((restaurant) => {
    const suitableDishes = restaurant.dishes.filter(
      (dish) =>
        isDishAllowed(dish, profile) &&
        (!filters.vegetarianOnly || dish.vegType === 'veg') &&
        (filters.maxPrice === undefined || dish.price <= filters.maxPrice),
    );
    if (suitableDishes.length === 0) {
      return [];
    }

    const fastestDish = suitableDishes.reduce((fastest, dish) =>
      dish.prepMinutes < fastest.prepMinutes ? dish : fastest,
    );
    const etaMinutes = estimateDeliveryMinutes(fastestDish.prepMinutes, profile, restaurant);
    if (filters.maxEtaMinutes !== undefined && etaMinutes > filters.maxEtaMinutes) {
      return [];
    }

    return [
      {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        description: restaurant.description,
        rating: restaurant.rating,
        priceBand: restaurant.priceBand,
        isOpen: isRestaurantOpenNow(restaurant),
        etaMinutes,
        minimumDishPrice: Math.min(...suitableDishes.map((dish) => dish.price)),
      },
    ];
  });
}

export async function getRestaurantMenu(prisma: PrismaClient, userId: string, restaurantId: string) {
  const [profile, restaurant] = await Promise.all([
    getCommerceProfile(prisma, userId),
    prisma.restaurant.findUnique({ where: { id: restaurantId }, include: { dishes: true } }),
  ]);
  if (!restaurant) {
    throw new ApiError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant was not found');
  }

  return {
    id: restaurant.id,
    name: restaurant.name,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    rating: restaurant.rating,
    isOpen: isRestaurantOpenNow(restaurant),
    dishes: restaurant.dishes
      .filter((dish) => isDishAllowed(dish, profile))
      .map((dish) => ({
        id: dish.id,
        name: dish.name,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
        spiceLevel: dish.spiceLevel,
        allergens: dish.allergens,
        price: dish.price,
        prepMinutes: dish.prepMinutes,
        rating: dish.rating,
        etaMinutes: estimateDeliveryMinutes(dish.prepMinutes, profile, restaurant),
      })),
  };
}

function normalizeAllergen(allergen: string): string {
  return allergen.trim().toLocaleLowerCase('en');
}
