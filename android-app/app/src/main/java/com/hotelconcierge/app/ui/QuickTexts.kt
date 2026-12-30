package com.hotelconcierge.app.ui

// Ready-made lines a guest can pick instead of typing.
// Keep in step with the web app (frontend/src/lib/quickTexts.js). A line must not contain a comma.
val QUICK_TEXTS = mapOf(
    "housekeeping" to listOf(
        "Clean the full room",
        "Clean the washroom",
        "Clean the windows",
        "Sweep and mop the floor",
        "Change the bed sheets",
        "Change the towels",
        "Empty the dustbin",
        "Dust the furniture",
        "Take away used plates",
        "Bad smell in the room",
        "Insects in the room",
    ),
    "maintenance" to listOf(
        "AC is not cooling",
        "No hot water",
        "Water is leaking",
        "Low water pressure",
        "Toilet flush is not working",
        "Drain is blocked",
        "TV is not working",
        "Wi-Fi is not working",
        "Light is not working",
        "Fan is not working",
        "Power socket is not working",
        "Door lock problem",
    ),
    "amenities" to listOf(
        "Extra towels",
        "Extra pillow",
        "Extra blanket",
        "Drinking water",
        "Soap and shampoo",
        "Toilet paper",
        "Toothbrush and toothpaste",
        "Shaving kit",
        "Slippers",
        "Hangers",
        "Iron and ironing board",
        "Tea and coffee sachets",
    ),
    "other" to listOf(
        "Too much noise nearby",
        "I want to change my room",
        "Problem with my bill",
        "My order is late",
        "Complaint about staff",
        "I need a doctor",
        "Help with luggage",
        "Laundry pickup",
        "Wake-up call",
        "Late check-out",
    ),
    "food" to listOf(
        "Less spicy",
        "Extra spicy",
        "No onion and garlic",
        "Jain food",
        "Less oil",
        "Less sugar",
        "Send plates and spoons",
    ),
    "table" to listOf(
        "Birthday",
        "Anniversary",
        "High chair for a child",
        "Window seat",
        "Quiet table",
        "Wheelchair access",
    ),
    "pool" to listOf(
        "Towels needed",
        "Coming with children",
        "Not a swimmer",
    ),
    "gym" to listOf(
        "Need a trainer",
        "First time at a gym",
        "Towels needed",
    ),
    "spa" to listOf(
        "Female therapist please",
        "Male therapist please",
        "Light pressure",
        "Strong pressure",
        "Back or neck pain",
    ),
)

// The text box is the only place the choice is kept: a line is ticked when the box contains it
// between commas or line breaks, so what the guest types by hand is never touched.
private fun finder(line: String) = Regex("(^|[,\\n])[ \\t]*${Regex.escape(line)}[ \\t]*(?=,|\\n|$)", RegexOption.IGNORE_CASE)

fun hasLine(text: String, line: String) = finder(line).containsMatchIn(text)

fun toggleLine(text: String, line: String): String {
    if (hasLine(text, line)) return finder(line).replaceFirst(text, "").replaceFirst(Regex("^[ \\t]*[,\\n][ \\t]*"), "")
    val start = text.trimEnd()
    if (start.isEmpty()) return line
    return start + (if (start.endsWith(",")) " " else ", ") + line
}
