import { describe, expect, it } from 'vitest';
import {
  distanceInKilometers,
  estimateDeliveryMinutes,
  isDishAllowed,
  isRestaurantOpenNow,
} from './commerce.js';
import { ConfirmationApprovalKind, OrderStatus } from '@prisma/client';
import { nextOrderTransition } from './order-simulator.js';
import { orderApprovalRequirements } from './ordering.js';

const userLocation = { latitude: 12.9716, longitude: 77.5946 };

describe('commerce safety and delivery estimates', () => {
  it('enforces veg, Jain, eggetarian, and allergen restrictions', () => {
    const profile = { ...userLocation, city: 'Bengaluru', allergens: ['peanut'] };
    const vegDish = { vegType: 'veg', jainFriendly: true, allergens: [] };
    const eggDish = { vegType: 'egg', jainFriendly: false, allergens: [] };
    const meatDish = { vegType: 'nonveg', jainFriendly: false, allergens: [] };
    const peanutDish = { vegType: 'veg', jainFriendly: true, allergens: [' Peanut '] };

    expect(isDishAllowed(vegDish, { ...profile, diet: 'veg' })).toBe(true);
    expect(isDishAllowed(eggDish, { ...profile, diet: 'veg' })).toBe(false);
    expect(isDishAllowed(eggDish, { ...profile, diet: 'eggetarian' })).toBe(true);
    expect(isDishAllowed(meatDish, { ...profile, diet: 'eggetarian' })).toBe(false);
    expect(isDishAllowed(vegDish, { ...profile, diet: 'jain' })).toBe(true);
    expect(isDishAllowed({ ...vegDish, jainFriendly: false }, { ...profile, diet: 'jain' })).toBe(false);
    expect(isDishAllowed(peanutDish, { ...profile, diet: 'veg' })).toBe(false);
    expect(isDishAllowed(vegDish, { ...profile, diet: 'unknown' })).toBe(false);
  });

  it('estimates delivery as prep time plus distance-based travel time', () => {
    const sameLocation = { id: 'R001', latitude: userLocation.latitude, longitude: userLocation.longitude };
    const distantRestaurant = { id: 'R002', latitude: 13.9716, longitude: userLocation.longitude };

    expect(distanceInKilometers(userLocation, sameLocation)).toBe(0);
    expect(estimateDeliveryMinutes(10, userLocation, sameLocation)).toBe(10);
    expect(distanceInKilometers(userLocation, distantRestaurant)).toBeGreaterThan(110);
    expect(estimateDeliveryMinutes(10, userLocation, distantRestaurant)).toBeGreaterThan(340);
  });

  it('uses India Standard Time and handles overnight opening hours', () => {
    const openingInstant = new Date('2026-12-21T04:30:00.000Z');
    const closingInstant = new Date('2026-12-21T17:30:00.000Z');
    const overnightInstant = new Date('2026-12-21T20:00:00.000Z');

    expect(isRestaurantOpenNow({ isOpen: true, openHours: '10:00-23:00' }, openingInstant)).toBe(true);
    expect(isRestaurantOpenNow({ isOpen: true, openHours: '10:00-23:00' }, closingInstant)).toBe(false);
    expect(isRestaurantOpenNow({ isOpen: false, openHours: '00:00-23:59' }, openingInstant)).toBe(false);
    expect(isRestaurantOpenNow({ isOpen: true, openHours: '22:00-02:00' }, overnightInstant)).toBe(true);
  });
});

describe('order status simulator transitions', () => {
  it('follows the persisted order lifecycle and stops after delivery or cancellation', () => {
    expect(nextOrderTransition(OrderStatus.PLACED)?.next).toBe(OrderStatus.ACCEPTED);
    expect(nextOrderTransition(OrderStatus.ACCEPTED)?.next).toBe(OrderStatus.PREPARING);
    expect(nextOrderTransition(OrderStatus.PREPARING)?.next).toBe(OrderStatus.OUT_FOR_DELIVERY);
    expect(nextOrderTransition(OrderStatus.OUT_FOR_DELIVERY)?.next).toBe(OrderStatus.DELIVERED);
    expect(nextOrderTransition(OrderStatus.DELIVERED)).toBeNull();
    expect(nextOrderTransition(OrderStatus.CANCELLED)).toBeNull();
  });
});

describe('order approval thresholds', () => {
  it('requires explicit approval only above the value threshold or profile budget', () => {
    expect(orderApprovalRequirements(2_000, null)).toEqual([]);
    expect(orderApprovalRequirements(2_001, null)).toEqual([ConfirmationApprovalKind.HIGH_VALUE]);
    expect(orderApprovalRequirements(500, 500)).toEqual([]);
    expect(orderApprovalRequirements(501, 500)).toEqual([
      ConfirmationApprovalKind.OVER_BUDGET,
    ]);
    expect(orderApprovalRequirements(2_001, 500)).toEqual([
      ConfirmationApprovalKind.HIGH_VALUE,
      ConfirmationApprovalKind.OVER_BUDGET,
    ]);
  });
});
