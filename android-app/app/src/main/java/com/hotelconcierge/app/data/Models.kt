package com.hotelconcierge.app.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// Shapes of the data the server sends. Names match the server's JSON
// (some endpoints use snake_case, some camelCase).

// ---------- Logins ----------

@Serializable
data class StaffProfile(val id: Int, val name: String, val email: String = "", val role: String)

@Serializable
data class StaffLoginResponse(val token: String, val staff: StaffProfile)

@Serializable
data class GuestProfile(val name: String, val roomNumber: String, val hotelName: String = "")

@Serializable
data class GuestLoginResponse(val token: String, val guest: GuestProfile)

@Serializable
data class RoomInfo(val roomNumber: String, val hotelName: String)

// ---------- Chat ----------

@Serializable
data class Message(
    val id: String, // big number: sent as text by the server
    @SerialName("stay_id") val stayId: Int,
    val sender: String, // guest | staff | system | bot
    @SerialName("staff_id") val staffId: Int? = null,
    val body: String,
    @SerialName("request_id") val requestId: Int? = null,
    @SerialName("read_at") val readAt: String? = null,
    @SerialName("created_at") val createdAt: String,
)

@Serializable
data class Conversation(
    @SerialName("stay_id") val stayId: Int,
    @SerialName("guest_name") val guestName: String,
    @SerialName("guest_login") val guestLogin: String,
    @SerialName("room_number") val roomNumber: String,
    @SerialName("last_body") val lastBody: String? = null,
    @SerialName("last_sender") val lastSender: String? = null,
    @SerialName("last_at") val lastAt: String? = null,
    val unread: Int = 0,
)

// ---------- Answers ----------

@Serializable
data class Faq(
    val id: Int,
    val category: String,
    val question: String,
    val answer: String,
    val keywords: String = "",
    @SerialName("sort_order") val sortOrder: Int = 0,
)

// ---------- Requests / tasks ----------

@Serializable
data class ServiceRequest(
    val id: Int,
    @SerialName("stay_id") val stayId: Int,
    val type: String,
    val department: String = "reception",
    val details: String = "",
    val status: String,
    @SerialName("assigned_to") val assignedTo: Int? = null,
    @SerialName("escalated_at") val escalatedAt: String? = null,
    @SerialName("created_at") val createdAt: String,
    @SerialName("room_number") val roomNumber: String = "",
    @SerialName("guest_name") val guestName: String = "",
    @SerialName("assigned_name") val assignedName: String? = null,
    @SerialName("alert_level") val alertLevel: Int = 0, // 1 late, 2 urgent
    val why: String = "", // only in the late alerts
    val floor: String? = null,
    @SerialName("assign_note") val assignNote: String = "",
    @SerialName("decline_note") val declineNote: String = "",
    @SerialName("declined_by") val declinedBy: List<Int> = emptyList(),
    @SerialName("hk_late_at") val hkLateAt: String? = null, // the housekeeping manager was told it is late
)

/** One line of the red bar: work that waits too long, and who should have done it. */
@Serializable
data class LateItem(val key: String, val page: String, val room: String, val text: String, val why: String, val since: String, val urgent: Boolean = false)

// ---------- Dining ----------

@Serializable
data class MenuItem(
    val id: Int,
    val category: String,
    val name: String,
    val description: String = "",
    @SerialName("price_paise") val pricePaise: Int,
    @SerialName("image_id") val imageId: Int? = null,
    val veg: Boolean = true,
    val popular: Boolean = false,
    val available: Boolean = true,
    @SerialName("sort_order") val sortOrder: Int = 0,
)

@Serializable
data class OrderLine(
    val name: String,
    val quantity: Int,
    @SerialName("unit_price_paise") val unitPricePaise: Int,
    val line: Int = 0,
    @SerialName("menu_item_id") val menuItemId: Int? = null,
)

@Serializable
data class Order(
    val id: Int,
    @SerialName("stay_id") val stayId: Int,
    val status: String, // placed | preparing | on_the_way | delivered | cancelled
    val note: String = "",
    @SerialName("total_paise") val totalPaise: Int,
    @SerialName("escalated_at") val escalatedAt: String? = null,
    @SerialName("created_at") val createdAt: String,
    @SerialName("room_number") val roomNumber: String = "",
    @SerialName("guest_name") val guestName: String = "",
    val items: List<OrderLine> = emptyList(),
    @SerialName("alert_level") val alertLevel: Int = 0,
    val why: String = "",
    /** How often it was changed, so nobody accepts or overwrites a version they have not seen. */
    val edits: Int = 0,
    @SerialName("tax_pct") val taxPct: Double = 0.0,
    @SerialName("has_payment") val hasPayment: Boolean = false,
    // Only in "order:changed": what was changed, and by whom.
    val change: String = "",
    @SerialName("by_guest") val byGuest: Boolean = false,
    @SerialName("by_staff_id") val byStaffId: Int? = null,
)

@Serializable
data class Bill(val orders: List<Order> = emptyList(), @SerialName("total_paise") val totalPaise: Int = 0)

@Serializable
data class UploadedImage(val id: Int, val url: String)

// ---------- Rooms & check-in ----------

@Serializable
data class RoomStay(val id: Int, val guestName: String, val guestLogin: String, val checkedInAt: String? = null, val guestPhone: String = "")

@Serializable
data class Room(
    val id: Int,
    val number: String,
    val link: String,
    val hkStatus: String = "ready",
    val dnd: Boolean = false,
    val stay: RoomStay? = null,
)

@Serializable
data class StayRef(val id: Int)

@Serializable
data class CheckinResponse(val stay: StayRef, val guestId: String, val code: String, val link: String)

@Serializable
data class NewCodeResponse(val guestId: String, val code: String)

@Serializable
data class GuestRoomState(val dnd: Boolean = false, @SerialName("hk_status") val hkStatus: String = "ready")

// ---------- Housekeeping ----------

@Serializable
data class HkRoom(
    val id: Int,
    val number: String,
    val floor: String? = null,
    @SerialName("hk_status") val status: String,
    @SerialName("hk_priority") val priority: Boolean = false,
    @SerialName("hk_note") val note: String = "",
    @SerialName("hk_assigned_to") val assignedTo: Int? = null,
    @SerialName("hk_assigned_name") val assignedName: String? = null,
    @SerialName("hk_updated_at") val updatedAt: String? = null,
    @SerialName("hk_decline_note") val declineNote: String = "",
    @SerialName("hk_declined_by") val declinedBy: List<Int> = emptyList(),
    val dnd: Boolean = false,
    val occupied: Boolean = false,
)

@Serializable
data class Housekeeper(
    val id: Int, val name: String, val floors: String = "", val duty: String = "on", val jobs: Int = 0, val suggested: Boolean = false,
    @SerialName("open_rooms") val openRooms: Int = 0, @SerialName("open_requests") val openRequests: Int = 0,
)

/** Auto: jobs ring everybody on duty. Manual: they ring the housekeeping manager. */
@Serializable
data class HkSetup(val mode: String = "auto", val manual: Boolean = false, val hasManager: Boolean = false, val duty: String = "on")

@Serializable
data class HkReportLine(
    val id: Int, val name: String, val day: String, val rooms: Int, val requests: Int,
    @SerialName("room_minutes") val roomMinutes: Int? = null, @SerialName("request_minutes") val requestMinutes: Int? = null,
)

/** A ring for a housekeeper or the manager, with the text to show. */
@Serializable
data class HkAlert(val title: String, val body: String = "")

// ---------- Team & settings ----------

@Serializable
data class StaffUser(
    val id: Int,
    val name: String,
    val login: String,
    val role: String,
    val floors: String = "",
    val active: Boolean = true,
    val duty: String = "on",
)

/** duty: on | break (housekeepers) | off. alone = nobody else of the department is on duty. */
@Serializable
data class MyDuty(val duty: String = "on", val alone: Boolean = false)

@Serializable
data class DutyChange(val staffId: Int = 0, val duty: String = "on")

@Serializable
data class HotelSettings(
    val name: String,
    @SerialName("autopilot_mode") val autopilotMode: String,
    @SerialName("night_start") val nightStart: String,
    @SerialName("night_end") val nightEnd: String,
    val timezone: String,
    @SerialName("escalate_after_minutes") val escalateAfterMinutes: Int,
    @SerialName("finish_after_minutes") val finishAfterMinutes: Int = 45,
    @SerialName("require_inspection") val requireInspection: Boolean,
    @SerialName("hk_show_name") val hkShowName: Boolean = true,
    @SerialName("payment_qr_image_id") val paymentQrImageId: Int? = null,
    @SerialName("upi_id") val upiId: String = "",
    @SerialName("payee_name") val payeeName: String = "",
    val gstin: String = "",
    @SerialName("tax_food_pct") val taxFoodPct: Double = 0.0,
    @SerialName("tax_vehicle_pct") val taxVehiclePct: Double = 0.0,
    @SerialName("tax_other_pct") val taxOtherPct: Double = 0.0,
    @SerialName("restaurant_open") val restaurantOpen: String = "12:00",
    @SerialName("restaurant_close") val restaurantClose: String = "23:00",
    @SerialName("table_booking_minutes") val tableBookingMinutes: Int = 90,
    @SerialName("review_url") val reviewUrl: String = "",
)

// ---------- Guest: hotel info (taxes, how to pay, restaurant hours) ----------

@Serializable
data class PaymentInfo(val qrImageId: Int? = null, val upiId: String = "", val payeeName: String = "", val ready: Boolean = false)

@Serializable
data class Taxes(val foodPct: Double = 0.0, val vehiclePct: Double = 0.0, val otherPct: Double = 0.0)

@Serializable
data class RestaurantInfo(val open: String = "12:00", val close: String = "23:00", val minutes: Int = 90, val tables: Int = 0)

@Serializable
data class GuestInfo(
    val hotelName: String = "",
    val today: String,
    val time: String,
    val taxes: Taxes = Taxes(),
    val payment: PaymentInfo = PaymentInfo(),
    val restaurant: RestaurantInfo = RestaurantInfo(),
    val vehicles: Int = 0,
    val facilities: List<String> = emptyList(), // which of pool, gym, spa can be booked
)

// ---------- Room bill ----------

@Serializable
data class BillStay(
    val id: Int, val roomNumber: String, val guestName: String, val guestLogin: String = "",
    val active: Boolean = true, val checkedInAt: String, val checkedOutAt: String? = null, val guestPhone: String = "",
)

@Serializable
data class BillHotel(val name: String = "", val gstin: String = "", val upiId: String = "", val payeeName: String = "")

@Serializable
data class BillItem(
    val id: Int,
    val kind: String, // room_service | restaurant | vehicle | facility | extra | discount
    val description: String,
    val amountPaise: Int,
    val taxPct: Double = 0.0,
    val taxPaise: Int = 0,
    val totalPaise: Int,
    val orderId: Int? = null,
    val vehicleBookingId: Int? = null,
    val createdAt: String,
    val locked: Boolean = false,
    val status: String? = null, // paid | pending | unpaid (null for a discount)
)

@Serializable
data class BillPayment(
    val id: Int, val amountPaise: Int, val method: String, val utr: String? = null,
    val status: String, // pending | confirmed | rejected
    val note: String = "", val fromGuest: Boolean = false, val staffName: String? = null,
    val chargeIds: List<Int> = emptyList(), val createdAt: String, val decidedAt: String? = null,
)

@Serializable
data class TaxLine(val pct: Double, val paise: Int)

@Serializable
data class RoomBill(
    val stay: BillStay,
    val billNo: String = "",
    val pdf: String = "", // the PDF's private address on the server; "" when there is none
    val pdfName: String = "Bill.pdf", // Room-101-Asha-Sample.pdf
    val whatsappText: String = "", // the message for the guest, written by the server
    val hotel: BillHotel = BillHotel(),
    val items: List<BillItem> = emptyList(),
    val payments: List<BillPayment> = emptyList(),
    val subtotalPaise: Int = 0,
    val discountPaise: Int = 0,
    val taxPaise: Int = 0,
    val taxes: List<TaxLine> = emptyList(),
    val totalPaise: Int = 0,
    val paidPaise: Int = 0,
    val pendingPaise: Int = 0,
    val balancePaise: Int = 0,
    val dueNowPaise: Int = 0,
)

@Serializable
data class BillSummary(
    val stayId: Int, val roomNumber: String, val guestName: String, val active: Boolean,
    val checkedInAt: String, val checkedOutAt: String? = null,
    val totalPaise: Int = 0, val paidPaise: Int = 0, val balancePaise: Int = 0, val pendingPayments: Int = 0,
)

@Serializable
data class PendingPayment(
    val id: Int, val stayId: Int, val roomNumber: String, val guestName: String,
    val amountPaise: Int, val utr: String = "", val createdAt: String,
)

@Serializable
data class BillChanged(val stayId: Int)

// ---------- Restaurant tables ----------

@Serializable
data class TableSlot(val time: String, val available: Boolean)

@Serializable
data class TableDay(val open: String, val close: String, val minutes: Int, val maxSeats: Int = 0, val slots: List<TableSlot> = emptyList())

@Serializable
data class TableBooking(
    val id: Int, val tableId: Int? = null, val tableName: String? = null, val tableSeats: Int? = null,
    val stayId: Int, val roomNumber: String = "", val guestName: String = "",
    val startsAt: String, val endsAt: String, val startLocal: String,
    val partySize: Int, val note: String = "", val status: String, val createdAt: String,
)

@Serializable
data class DiningTable(val id: Int, val name: String, val seats: Int, val active: Boolean = true)

// ---------- Vehicles ----------

@Serializable
data class BookedRange(val startsAt: String, val endsAt: String, val startLocal: String, val endLocal: String)

@Serializable
data class Vehicle(
    val id: Int,
    val type: String,
    val name: String = "",
    val plateNumber: String = "",
    val seats: Int = 4,
    val pricePaise: Int = 0,
    val priceUnit: String = "hour", // hour | day | trip
    val available: Boolean = true,
    val note: String = "",
    val driverName: String? = null,
    val driverPhone: String? = null,
    val booked: List<BookedRange> = emptyList(),
    val busyNow: Boolean = false,
)

@Serializable
data class BookingVehicle(
    val type: String, val name: String = "", val plateNumber: String = "",
    val driverName: String = "", val driverPhone: String = "", val priceUnit: String = "hour",
)

@Serializable
data class VehicleBooking(
    val id: Int, val vehicleId: Int, val stayId: Int, val vehicle: BookingVehicle,
    val roomNumber: String = "", val guestName: String = "",
    val startsAt: String, val endsAt: String, val startLocal: String, val endLocal: String,
    val hours: Int = 1, val pricePaise: Int, val status: String, val note: String = "", val createdAt: String,
)

// ---------- Swimming pool, gym and spa ----------

@Serializable
data class Facility(
    val id: Int,
    val kind: String, // pool | gym | spa
    val name: String,
    val note: String = "",
    val open: String,
    val close: String,
    val minutes: Int,
    val capacity: Int,
    val pricePaise: Int = 0, // per person, 0 = free
    val active: Boolean = true,
)

@Serializable
data class FacilitySlot(val time: String, val left: Int)

@Serializable
data class FacilityDay(val slots: List<FacilitySlot> = emptyList())

@Serializable
data class FacilityBooking(
    val id: Int, val facilityId: Int, val kind: String, val name: String, val stayId: Int,
    val roomNumber: String = "", val guestName: String = "",
    val startsAt: String, val endsAt: String, val startLocal: String, val endLocal: String,
    val people: Int, val pricePaise: Int = 0, val status: String, val note: String = "", val createdAt: String,
)

// ---------- Live events ----------

@Serializable
data class AutopilotHandled(val stayId: Int, val action: String)

@Serializable
/** After checkout, [feedback] is the token of the thank-you page that asks for a Google rating. */
data class SessionEnded(val reason: String = "", val feedback: String? = null)

@Serializable
data class Typing(val stayId: Int? = null, val from: String = "")

@Serializable
data class MessagesRead(val stayId: Int, val by: String)
