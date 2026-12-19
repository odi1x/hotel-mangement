import prisma from '../prisma.js';
import { verifyToken, cors } from '../utils.js';
import { completeActiveTasksForApartment } from './admin-resources.js';
import calendarHandler from '../server/calendar/handler.js';

const CALENDAR_ACTIONS = new Set(['calendar', 'calendar-events', 'calendar-export', 'calendar-blocks']);
export const config = { maxDuration: 60 };

/**
 * /api/apartments
 *
 * GET    → list apartments for this user
 * POST   → create a new apartment
 * PUT    → update an existing apartment (by id in body)
 * DELETE → delete apartment by ?id=…
 *
 * Post-Phase-2b schema. Only these fields exist on Apartment:
 *   - basePrice
 *   - owner
 *   - cleaningFeePerStay
 *   - platformFeeType, platformFee
 *   - name, type, description, images, coverPhoto, licenseId
 *   - needsCleaning, lastCleanedAt
 *
 * Dropped in 2b: rentCost, rentPeriod, cleaningType, cleaningCost,
 * otherExpenseLabel, otherExpenseAmount. Any client still sending those
 * fields — they're ignored silently rather than throwing.
 */
export default async function handler(req, res) {
  if (CALENDAR_ACTIONS.has(req.query.action)) return calendarHandler(req, res);
  if (cors(req, res)) return;

  const user = verifyToken(req);
  if (!user) {
    return res.status(401).json({ message: 'Unauthorized' });
  }

  const targetUserId = user.adminId || user.userId;

  try {
    if (req.method === 'GET') {
      const apartments = await prisma.apartment.findMany({
        where: { userId: targetUserId },
        orderBy: { createdAt: 'desc' }
      });
      return res.status(200).json(apartments);
    }

    else if (req.method === 'POST') {
      const {
        name, owner, type, description, basePrice,
        cleaningFeePerStay,
        platformFeeType, platformFee,
        licenseId, images, coverPhoto, economicCategory, location, isActive
      } = req.body;
      const apartment = await prisma.apartment.create({
        data: {
          userId: targetUserId,
          name,
          owner: owner || null,
          type,
          economicCategory: economicCategory || null,
          location: location || null,
          description,
          basePrice: parseFloat(basePrice) || 0,
          cleaningFeePerStay: cleaningFeePerStay ? parseFloat(cleaningFeePerStay) : null,
          platformFeeType,
          platformFee: platformFee ? parseFloat(platformFee) : null,
          licenseId: licenseId || null,
          images: Array.isArray(images) ? images.slice(0, 10) : [],
          coverPhoto: coverPhoto || null,
          isActive: isActive !== undefined ? isActive : true,
        },
      });
      return res.status(201).json(apartment);
    }

    else if (req.method === 'PUT') {
      const {
        id, name, owner, type, description, basePrice, needsCleaning,
        cleaningFeePerStay,
        platformFeeType, platformFee,
        licenseId, images, coverPhoto, economicCategory, location, isActive
      } = req.body;

      // Verify ownership
      const existing = await prisma.apartment.findUnique({ where: { id } });
      if (!existing || existing.userId !== targetUserId) {
        return res.status(403).json({ message: 'Forbidden' });
      }

      const cappedImages = (Array.isArray(images) ? images : existing.images).slice(0, 10);
      const requestedCover = coverPhoto !== undefined ? coverPhoto : existing.coverPhoto;

      const updateData = {
        name,
        owner: owner !== undefined ? owner : existing.owner,
        type,
        economicCategory: economicCategory !== undefined ? economicCategory : existing.economicCategory,
        location: location !== undefined ? location : existing.location,
        description,
        basePrice: parseFloat(basePrice) || 0,
        cleaningFeePerStay: cleaningFeePerStay ? parseFloat(cleaningFeePerStay) : null,
        platformFeeType,
        platformFee: platformFee ? parseFloat(platformFee) : null,
        licenseId: licenseId || null,
        images: cappedImages,
        coverPhoto: cappedImages.includes(requestedCover) ? requestedCover : (cappedImages[0] || null),
      };

      if (needsCleaning !== undefined) {
        updateData.needsCleaning = needsCleaning;
        if (needsCleaning === false) {
          updateData.lastCleanedAt = new Date();
        }
      }

      if (isActive !== undefined) {
        updateData.isActive = isActive;
      }

      const apartment = await prisma.apartment.update({
        where: { id },
        data: updateData,
      });

      // If we just marked this apartment as cleaned, also complete any
      // active cleaning tasks — one-tap flow: the "mark cleaned" button
      // in Apartments/Search view now records completion in the task
      // ledger too, so the Cleaning tab stays consistent.
      if (needsCleaning === false) {
        try {
          await completeActiveTasksForApartment(id, targetUserId, user.userId);
        } catch (e) {
          console.error('Failed to complete cleaning tasks on apartment update:', e);
        }
      }
      return res.status(200).json(apartment);
    }

    else if (req.method === 'DELETE') {
      const { id } = req.query;

      const existing = await prisma.apartment.findUnique({ where: { id } });
      if (!existing || existing.userId !== targetUserId) {
        return res.status(403).json({ message: 'Forbidden' });
      }

      await prisma.apartment.delete({
        where: { id },
      });
      return res.status(204).end();
    }

    else {
      return res.status(405).json({ message: 'Method Not Allowed' });
    }
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'Internal Server Error' });
  }
}
