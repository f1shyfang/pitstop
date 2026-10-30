const HEADERS = { "Cache-Control": "private, no-store, max-age=0" };

export async function GET() {
  return Response.json(
    {
      error: {
        code: "NOT_FOUND",
        message: "Brand route not found.",
        requestId: crypto.randomUUID(),
      },
    },
    { status: 404, headers: HEADERS },
  );
}

export async function PUT() {
  return GET();
}

export async function POST() {
  return GET();
}

export async function DELETE() {
  return GET();
}
