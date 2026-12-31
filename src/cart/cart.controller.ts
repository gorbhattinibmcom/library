import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CartService } from './cart.service';
import { AddCartItemDto, UpdateCartItemDto } from './dto/cart.dto';

@ApiTags('cart')
@ApiBearerAuth()
@Controller('cart')
export class CartController {
  constructor(private readonly cart: CartService) {}

  @Get()
  @ApiOperation({ summary: 'Current cart with live prices, availability and totals' })
  get(@CurrentUser() user: AuthUser) {
    return this.cart.getCart(user.id);
  }

  @Post('items')
  @ApiOperation({ summary: 'Add a book (increments quantity if already in the cart)' })
  add(@CurrentUser() user: AuthUser, @Body() dto: AddCartItemDto) {
    return this.cart.addItem(user.id, dto);
  }

  @Patch('items/:bookId')
  @ApiOperation({ summary: 'Set the quantity of a cart line' })
  update(
    @CurrentUser() user: AuthUser,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() dto: UpdateCartItemDto,
  ) {
    return this.cart.updateItem(user.id, bookId, dto);
  }

  @Delete('items/:bookId')
  @ApiOperation({ summary: 'Remove a book from the cart' })
  remove(@CurrentUser() user: AuthUser, @Param('bookId', ParseUUIDPipe) bookId: string) {
    return this.cart.removeItem(user.id, bookId);
  }

  @Delete()
  @HttpCode(204)
  @ApiOperation({ summary: 'Empty the cart' })
  clear(@CurrentUser() user: AuthUser) {
    return this.cart.clear(user.id);
  }
}
