
import { supabaseAdmin } from "@/lib/supabase-admin";
import { createTicketForHolder } from "@/lib/tickets";

export async function fulfillOrder(orderId: string) {
  const { data: order, error: orderError } =
    await supabaseAdmin
      .from("orders")
      .select(`
        id,
        order_number,
        status,
        total_cents,
        currency
      `)
      .eq("id", orderId)
      .single();

  if (orderError || !order) {
    throw new Error(`Order not found: ${orderId}`);
  }

  if (order.status !== "paid") {
    throw new Error(
      `Order ${order.order_number} is not paid.`
    );
  }

  const { data: orderItems, error: itemsError } =
    await supabaseAdmin
      .from("order_items")
      .select(`
        id,
        order_id,
        ticket_type_id,
        quantity
      `)
      .eq("order_id", order.id);

  if (itemsError) {
    throw new Error(
      `Unable to load order items: ${itemsError.message}`
    );
  }

  if (!orderItems?.length) {
    throw new Error(
      `Order ${order.order_number} has no order items.`
    );
  }

  const { data: holders, error: holdersError } =
    await supabaseAdmin
      .from("order_holders")
      .select(`
        id,
        order_id,
        order_item_id,
        sequence_number,
        first_name,
        last_name,
        email,
        phone,
        dietary_requirements,
        is_purchaser
      `)
      .eq("order_id", order.id)
      .order("sequence_number", {
        ascending: true,
      });

  if (holdersError) {
    throw new Error(
      `Unable to load order holders: ${holdersError.message}`
    );
  }

  if (!holders?.length) {
    throw new Error(
      `Order ${order.order_number} has no players.`
    );
  }

  const expectedTicketCount = orderItems.reduce(
    (sum, item) => sum + item.quantity,
    0
  );

  if (holders.length !== expectedTicketCount) {
    throw new Error(
      `Order ${order.order_number} expects ${expectedTicketCount} players but has ${holders.length}.`
    );
  }

  const ticketTypeIds = [
    ...new Set(orderItems.map((item) => item.ticket_type_id)),
  ];

  const { data: ticketTypes, error: ticketTypesError } =
    await supabaseAdmin
      .from("ticket_types")
      .select(`
        id,
        event_id
      `)
      .in("id", ticketTypeIds);

  if (ticketTypesError) {
    throw new Error(
      `Unable to load ticket types: ${ticketTypesError.message}`
    );
  }

  if (!ticketTypes?.length) {
    throw new Error(
      `No ticket types found for order ${order.order_number}.`
    );
  }

  const tickets = [];

  for (const holder of holders) {
    const orderItem = orderItems.find(
      (item) => item.id === holder.order_item_id
    );

    if (!orderItem) {
      throw new Error(
        `Holder ${holder.id} references a missing order item.`
      );
    }

    const ticketType = ticketTypes.find(
      (ticket) => ticket.id === orderItem.ticket_type_id
    );

    if (!ticketType) {
      throw new Error(
        `Order item ${orderItem.id} references a missing ticket type.`
      );
    }

    const { data: existingTicket, error: existingError } =
      await supabaseAdmin
        .from("tickets")
        .select(`
          id,
          ticket_number,
          event_id,
          holder_id,
          holder_email,
          dietary_requirements,
          status,
          order_holder_id
        `)
        .eq("order_holder_id", holder.id)
        .maybeSingle();

    if (existingError) {
      throw new Error(
        `Unable to check existing ticket for holder ${holder.id}: ${existingError.message}`
      );
    }

    if (existingTicket) {
      tickets.push({
        ticket: existingTicket,
        claimToken: undefined,
        claimExpiresAt: undefined,
      });
      continue;
    }

    const result = await createTicketForHolder({
      orderId: order.id,
      orderItemId: orderItem.id,
      orderHolderId: holder.id,
      ticketTypeId: ticketType.id,
      eventId: ticketType.event_id,
      holder: {
        firstName: holder.first_name,
        lastName: holder.last_name,
        email: holder.email ?? undefined,
        phone: holder.phone ?? undefined,
        dietaryRequirements: holder.dietary_requirements,
        isPurchaser: holder.is_purchaser,
      },
    });

    tickets.push({
      ticket: result.ticket,
      claimToken: result.claimToken,
      claimExpiresAt: result.claimExpiresAt,
    });
  }

  return {
    order,
    tickets,
  };
}
