import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { dishRowSchema, restaurantRowSchema } from '../dataset/schema.js';

const datasetDirectory = path.resolve(process.cwd(), 'data', 'twiggy_genie_v1');
const restaurants = restaurantRowSchema
  .array()
  .parse(JSON.parse(await readFile(path.join(datasetDirectory, 'restaurants.json'), 'utf8')));
const dishes = dishRowSchema
  .array()
  .parse(JSON.parse(await readFile(path.join(datasetDirectory, 'dishes.json'), 'utf8')));

const restaurantIds = new Set(restaurants.map((restaurant) => restaurant.id));
if (restaurantIds.size !== restaurants.length) {
  throw new Error('Dataset contains duplicate restaurant ids');
}
if (new Set(dishes.map((dish) => dish.id)).size !== dishes.length) {
  throw new Error('Dataset contains duplicate dish ids');
}
const unknownRestaurant = dishes.find((dish) => !restaurantIds.has(dish.restaurant_id));
if (unknownRestaurant) {
  throw new Error(`Dish ${unknownRestaurant.id} references an unknown restaurant`);
}

const prisma = new PrismaClient();
try {
  const inserted = await prisma.$transaction(async (transaction) => {
    const restaurantsResult = await transaction.restaurant.createMany({
      data: restaurants.map((restaurant) => ({
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        description: restaurant.description,
        latitude: restaurant.lat,
        longitude: restaurant.lng,
        rating: restaurant.rating,
        openHours: restaurant.open_hours,
        isOpen: restaurant.is_open,
        priceBand: restaurant.price_band,
      })),
      skipDuplicates: true,
    });
    const dishesResult = await transaction.dish.createMany({
      data: dishes.map((dish) => ({
        id: dish.id,
        restaurantId: dish.restaurant_id,
        name: dish.name,
        vegType: dish.veg_type,
        jainFriendly: dish.jain_friendly,
        spiceLevel: dish.spice_level,
        allergens: dish.allergens,
        price: dish.price,
        prepMinutes: dish.prep_minutes,
        rating: dish.rating,
      })),
      skipDuplicates: true,
    });
    return { restaurants: restaurantsResult.count, dishes: dishesResult.count };
  });

  console.info(
    `Seeded ${inserted.restaurants} restaurants and ${inserted.dishes} dishes (${restaurants.length} and ${dishes.length} in source).`,
  );
} finally {
  await prisma.$disconnect();
}
