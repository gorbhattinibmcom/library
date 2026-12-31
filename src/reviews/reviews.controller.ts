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
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PaginationQueryDto } from '../common/dto/pagination.dto';
import { Public } from '../common/decorators/public.decorator';
import { CreateReviewDto, UpdateReviewDto } from './dto/reviews.dto';
import { ReviewsService } from './reviews.service';

@ApiTags('reviews')
@Controller()
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Public()
  @Get('books/:bookId/reviews')
  @ApiOperation({ summary: 'List reviews for a book' })
  list(@Param('bookId', ParseUUIDPipe) bookId: string, @Query() query: PaginationQueryDto) {
    return this.reviews.listForBook(bookId, query);
  }

  @ApiBearerAuth()
  @Post('books/:bookId/reviews')
  @ApiOperation({ summary: 'Review a book (verified purchasers only, one per book)' })
  create(
    @CurrentUser() user: AuthUser,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() dto: CreateReviewDto,
  ) {
    return this.reviews.create(user.id, bookId, dto);
  }

  @ApiBearerAuth()
  @Patch('reviews/:id')
  @ApiOperation({ summary: 'Edit your review' })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateReviewDto,
  ) {
    return this.reviews.update(user, id, dto);
  }

  @ApiBearerAuth()
  @HttpCode(204)
  @Delete('reviews/:id')
  @ApiOperation({ summary: 'Delete your review (admins may delete any)' })
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.reviews.remove(user, id);
  }
}
