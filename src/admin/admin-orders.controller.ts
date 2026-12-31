import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { OrdersService } from '../orders/orders.service';
import { ListAdminOrdersQueryDto, UpdateOrderStatusDto } from './dto/admin-orders.dto';

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @ApiOperation({ summary: 'List all orders, optionally by status' })
  list(@Query() query: ListAdminOrdersQueryDto) {
    return this.orders.listAll(query, query.status);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Order detail (any customer)' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.orders.getAny(id);
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'Change order status (validated by the state machine)' })
  setStatus(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateOrderStatusDto) {
    return this.orders.changeStatus(id, dto.status);
  }
}
