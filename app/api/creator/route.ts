import { NextResponse } from "next/server";
import {
  trackCreator,
  getCreatorCount,
  getAllCreators,
  deleteCreator,
} from "@/lib/db";

// POST - Track a new token creation by a creator
export async function POST(request: Request) {
  try {
    const { creator } = await request.json();

    if (!creator || typeof creator !== "string") {
      return NextResponse.json(
        { error: "Creator address is required" },
        { status: 400 },
      );
    }

    const tokenCount = trackCreator(creator);

    return NextResponse.json({
      creator,
      tokenCount,
    });
  } catch (error) {
    console.error("Error tracking creator:", error);
    return NextResponse.json(
      { error: "Failed to track creator" },
      { status: 500 },
    );
  }
}

// GET - Get creator count or all creators
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const creator = searchParams.get("creator");

    if (creator) {
      const tokenCount = getCreatorCount(creator);
      return NextResponse.json({ creator, tokenCount });
    }

    // Return all creators
    const creators = getAllCreators();
    return NextResponse.json({ creators });
  } catch (error) {
    console.error("Error fetching creators:", error);
    return NextResponse.json(
      { error: "Failed to fetch creators" },
      { status: 500 },
    );
  }
}

// DELETE - Remove a creator from the database
export async function DELETE(request: Request) {
  try {
    const { creator } = await request.json();

    if (!creator || typeof creator !== "string") {
      return NextResponse.json(
        { error: "Creator address is required" },
        { status: 400 },
      );
    }

    const deleted = deleteCreator(creator);

    return NextResponse.json({
      success: deleted,
      creator,
    });
  } catch (error) {
    console.error("Error deleting creator:", error);
    return NextResponse.json(
      { error: "Failed to delete creator" },
      { status: 500 },
    );
  }
}
